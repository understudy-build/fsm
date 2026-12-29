// Usage: node measure.mjs [output.json]. Build the library first.
import { execFile } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { gzipSync } from "node:zlib"

import { bundle, checkout, problems, root, styles } from "./build.mjs"

const run = promisify(execFile)

async function instantiations(file, library) {
  const dir = mkdtempSync(join(tmpdir(), "fsm-problems-"))
  try {
    const config = join(dir, "tsconfig.json")
    const dist = resolve(library, "dist")
    const paths = {
      "@understudy-build/fsm": [`${dist}/index.d.ts`],
      "@understudy-build/fsm/*": [`${dist}/*.d.ts`],
    }
    const compilerOptions = { paths, types: [], noEmit: true }
    writeFileSync(
      config,
      JSON.stringify({
        extends: join(root, "tsconfig.json"),
        compilerOptions,
        files: [file],
        include: [],
      }),
    )
    const tsc = resolve(checkout, "node_modules/typescript/bin/tsc")
    const { stdout } = await run(process.execPath, [
      tsc,
      "-p",
      config,
      "--extendedDiagnostics",
      "--singleThreaded",
    ])
    return Number(/Instantiations:\s+(\d+)/.exec(stdout)[1])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Measure one solution on the library built in `library`, or say why it does not work there. */
async function inspect({ problem, style, library = checkout, compilerOnly = false }) {
  const { stdout } = await run(
    process.execPath,
    [
      join(root, "mistakes.mjs"),
      problem,
      style,
      "--library",
      library,
      ...(compilerOnly ? ["--compiler-only"] : []),
    ],
    // XState 6 takes seconds to explain some errors, and tries over a hundred mistakes.
    { timeout: 1_200_000 },
  )
  const mistakes = JSON.parse(stdout)
  if (mistakes.fault) return mistakes
  const code = await bundle(`export { create } from "./${problem}/${style}.js"`, {
    library,
    minify: true,
  })
  return {
    ...mistakes,
    gzip: gzipSync(code, { level: 9 }).length,
    instantiations: await instantiations(join(root, problem, `${style}.ts`), library),
  }
}

/** Measure solutions in parallel and return the results in the same order. */
export async function measure(solutions) {
  const queue = [...solutions.entries()]
  const results = []
  // Leave two cores free, so the machine stays usable.
  const workers = Array.from({ length: Math.max(2, availableParallelism() - 2) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift())
      results[next[0]] = await inspect(next[1])
  })
  await Promise.all(workers)
  return results
}

/** Time one problem in its own process, so that it does not inherit another's heap. */
export async function time(problem, ...reference) {
  const { stdout } = await run(process.execPath, [join(root, "speed.mjs"), problem, ...reference])
  return JSON.parse(stdout)
}

if (import.meta.main) {
  const solutions = problems.flatMap((problem) => styles.map((style) => ({ problem, style })))
  const measured = await measure(solutions)
  const results = Object.fromEntries(problems.map((problem) => [problem, {}]))
  for (const [index, { problem, style }] of solutions.entries()) {
    const { fault } = measured[index]
    if (fault) throw new Error(`${problem} ${style} ${fault}`)
    results[problem][style] = measured[index]
  }
  // Speed runs last and alone, so that no other work disturbs it.
  for (const problem of problems)
    for (const [style, speed] of Object.entries(await time(problem)))
      results[problem][style].speed = speed
  const output = process.argv[2]
  if (output) writeFileSync(output, JSON.stringify(results, null, 2) + "\n")
  for (const problem of problems)
    for (const style of styles) {
      const { unnoticed, speed, ...rest } = results[problem][style]
      const times = Object.entries(speed).map(([size, time]) => `${size}: ${time.toFixed(2)}`)
      console.log(
        problem.padEnd(10),
        style.padEnd(7),
        JSON.stringify({ ...rest, unnoticed: unnoticed.length }),
        times.join("  "),
      )
    }
}
