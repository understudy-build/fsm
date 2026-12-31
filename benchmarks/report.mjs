import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

import { baseline, bundle } from "./bundle.mjs"
import { compare } from "./dispatch.mjs"
import { memory } from "./memory.mjs"
import { problems } from "./problems/build.mjs"
import { measure, time } from "./problems/measure.mjs"
import { compilers, instantiations } from "./types.mjs"

// Print measurements of this checkout next to a reference checkout, as Markdown for a pull request.
// Build both and run benchmarks/size.mjs here first: it lists the bundles to compare.
const [checkout, label = "reference"] = process.argv.slice(2)
assert(checkout, "Pass a checkout of the reference revision, after building it")
const reference = baseline(checkout)
const revision = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
  cwd: checkout,
  encoding: "utf8",
}).trim()

const count = (value) => value.toLocaleString("en-US")
const signed = (text) => (text.startsWith("-") ? text.replace("-", "−") : "+" + text)
const percent = (ratio) => signed((ratio * 100).toFixed(1) + "%")
const change = (before, after) => {
  if (before === undefined) return "new"
  if (before === after) return "0"
  return `${signed(count(after - before))} (${percent(after / before - 1)})`
}
/** A consumer that uses an API this change adds does not compile against the reference. */
const unlessNew = (measurement) => measurement.catch(() => undefined)
const table = (head, rows) =>
  [head, head.map((_, index) => (index ? "--:" : "---")), ...rows]
    .map((row) => `| ${row.join(" | ")} |`)
    .join("\n")
const details = (summary, body) => `<details><summary>${summary}</summary>\n\n${body}\n\n</details>`

/** Show the rows that moved, the headlines alone if any did, and fold the rest. */
function section(title, { head, rows, note }) {
  const all = rows.map(({ cells }) => cells)
  const moved = rows.filter((row) => row.moved)
  const headlines = moved.filter(({ headline }) => headline)
  const shown = (headlines.length ? headlines : moved).map(({ cells }) => cells)
  return [
    `### ${title}`,
    note,
    shown.length ? table(head, shown) : "No change.",
    details(`All ${rows.length} measurements, ${moved.length} changed`, table(head, all)),
  ].join("\n\n")
}

// A change to a shared module moves most bundles, so these stand for the rest.
const headlines = new Set([
  "machine",
  "machine,actor",
  "machine,actor,task",
  "machine,actor,child",
  "machine,parallel",
  "core",
  "root",
  "compose",
  "activities",
  "workflow",
  "verify",
  "persist",
  "inspect",
  "visual",
  "react machine + useMachine",
  "vue machine + useMachine",
  "svelte machine + useMachine",
  "solid machine + useMachine",
])

async function sizes() {
  const rows = []
  for (const [name, after] of JSON.parse(readFileSync("artifacts/sizes.json", "utf8"))) {
    const { contents, options } = after
    const before = await unlessNew(bundle(contents, { ...options, root: reference }))
    rows.push({
      moved: before?.minified !== after.minified,
      headline: headlines.has(name),
      cells: [
        `\`${name}\``,
        before ? count(before.gzip) : "",
        count(after.gzip),
        change(before?.gzip, after.gzip),
        change(before?.minified, after.minified),
      ],
    })
  }
  const head = ["Bundle", label, "This PR", "Gzip", "Minified"]
  return section("Bundle size", { head, rows, note: "Gzip bytes, frameworks excluded." })
}

async function types() {
  const files = {
    Tasks: "benchmarks/types.ts",
    Children: "examples/checkout.ts",
    Regions: "examples/overlay.ts",
    Schemas: "examples/payment.ts",
  }
  const rows = []
  for (const [name, file] of Object.entries(files)) {
    for (const [compiler, version] of Object.entries(compilers)) {
      const [before, after] = await Promise.all([
        unlessNew(instantiations(file, { compiler, root: reference })),
        instantiations(file, { compiler }),
      ])
      rows.push({
        moved: before !== after,
        cells: [
          `${name} (\`${file}\`)`,
          version,
          before ? count(before) : "",
          count(after),
          change(before, after),
        ],
      })
    }
  }
  const head = ["Machine", "Compiler", label, "This PR", "Change"]
  return section("Type instantiations", { head, rows, note: "Work the compiler does per file." })
}

async function heap() {
  const [before, after] = [await memory(reference), await memory()]
  const rows = Object.entries(after).map(([name, bytes]) => {
    const [old, now] = [before[name], bytes].map(Math.round)
    // Two runs of one build differ by less than half of this.
    const moved = Math.abs(now / old - 1) > 0.01
    return { moved, cells: [name, count(old), count(now), change(old, now)] }
  })
  const head = ["Kept in memory", label, "This PR", "Change"]
  const note =
    "Bytes that each one keeps on the heap of a production build. It counts as changed past 1%."
  return section("Memory", { head, rows, note })
}

const shifted = ({ low, high }) => low > 0.03 || high < -0.03

async function speed() {
  const rows = (await compare(reference)).map(({ name, before, after, change, low, high }) => ({
    moved: shifted({ low, high }),
    cells: [
      name,
      count(Math.round(before)),
      count(Math.round(after)),
      percent(change),
      `${percent(low)} to ${percent(high)}`,
    ],
  }))
  const head = ["Operation", `${label} (ns)`, "This PR (ns)", "Change", "Range"]
  const note =
    "Both builds ran in turn on this runner. An operation counts as changed when nine rounds in ten moved more than 3% in the same direction."
  return section("Speed", { head, rows, note })
}

/** Solve the problems of benchmarks/problems with the reference library and with this one. */
const solve = () => {
  const solution = { style: "fsm", compilerOnly: true }
  return measure(
    problems.flatMap((problem) => [
      { ...solution, problem, library: reference },
      { ...solution, problem },
    ]),
  )
}
async function hard(solutions) {
  const rows = []
  const broken = []
  const caught = { before: 0, after: 0, total: 0 }
  for (const [index, problem] of problems.entries()) {
    const [before, after] = solutions.slice(index * 2, index * 2 + 2)
    const name = problem[0].toUpperCase() + problem.slice(1)
    const row = (measure, was, is, change, moved) =>
      rows.push({ moved, cells: [name, measure, was, is, change] })
    if (after.fault) {
      broken.push(`${name} ${after.fault}`)
      row("Rules", before.fault ?? "follows the rules", after.fault, "", true)
      continue
    }
    caught.before += before.compiler ?? 0
    caught.after += after.compiler
    caught.total += after.total
    const measures = {
      [`Caught mistakes, of ${after.total}`]: "compiler",
      "Gzip bytes": "gzip",
      "Type instantiations": "instantiations",
    }
    for (const [measure, key] of Object.entries(measures)) {
      const was = before[key]
      const cells = [
        was === undefined ? "" : count(was),
        count(after[key]),
        change(was, after[key]),
      ]
      row(measure, ...cells, was !== after[key])
    }
    // A solution that fails on the reference has no speed to compare with.
    if (before.fault) continue
    const { size, change: ratio, low, high, ...times } = await time(problem, reference)
    const nanoseconds = [times.before, times.after].map((value) => count(Math.round(value * 1000)))
    const range = `${percent(ratio)}, ${percent(low)} to ${percent(high)}`
    row(
      size > 1 ? `Speed with ${size} items (ns)` : "Speed (ns)",
      ...nanoseconds,
      range,
      shifted({ low, high }),
    )
  }
  const works = problems.length - broken.length
  const note = [
    "Eight screens that are hard to model, each [solved with fsm](https://github.com/understudy-build/fsm/tree/main/benchmarks/problems) and checked against its rules on random schedules. Both sides run the solutions of this PR.",
    broken.length
      ? `**${works} of ${problems.length} solutions work with this PR.** ${broken.join(". ")}.`
      : `All ${works} solutions follow their rules.`,
    caught.total &&
      `The compiler catches ${caught.after} of ${caught.total} deliberate mistakes (${label}: ${caught.before}).`,
  ]
    .filter(Boolean)
    .join(" ")
  const head = ["Problem", "Measure", label, "This PR", "Change"]
  return section("Hard problems", { head, rows, note })
}

// Speed comes last and alone, so that no other work disturbs it.
const report = [await sizes(), await types(), await heap()]
const solutions = await solve()
report.push(await speed(), await hard(solutions))
console.log(
  [
    "## Library measurements",
    `Compared with ${label} at ${revision}.` +
      (reference === checkout
        ? ""
        : " The reference re-exports its grouped helpers at the root for comparison."),
    ...report,
  ].join("\n\n"),
)
