import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

import { bundle } from "./bundle.mjs"
import { compare } from "./dispatch.mjs"
import { memory } from "./memory.mjs"
import { compilers, instantiations } from "./types.mjs"

// Print the cost of this checkout next to a reference checkout, as Markdown for a pull request.
// Build both and run benchmarks/size.mjs here first: it lists the bundles to compare.
const [reference, label = "reference"] = process.argv.slice(2)
assert(reference, "Pass a checkout of the reference revision, after building it")
const revision = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
  cwd: reference,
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

async function speed() {
  const rows = (await compare(reference)).map(({ name, before, after, change, low, high }) => ({
    moved: low > 0.03 || high < -0.03,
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

// Speed comes last and alone, so that no other work disturbs it.
const report = [await sizes(), await types(), await heap(), await speed()]
console.log(
  ["## Cost of this change", `Compared with ${label} at ${revision}.`, ...report].join("\n\n"),
)
