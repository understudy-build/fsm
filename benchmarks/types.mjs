import { execFile } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { promisify } from "node:util"

import { checkTable } from "./docs.mjs"

const run = promisify(execFile)
export const compilers = {
  ts5: "TypeScript 5.9",
  ts6: "TypeScript 6.0",
  typescript: "TypeScript 7.1",
}

/** Count the types that a compiler instantiates for a file that uses the package built in `root`. */
export async function instantiations(file, { compiler, root = "." }) {
  const dir = mkdtempSync(join(tmpdir(), "fsm-types-"))
  try {
    const installed = join(dir, "node_modules/@understudy-build/fsm")
    mkdirSync(installed, { recursive: true })
    for (const part of ["package.json", "dist"])
      cpSync(resolve(root, part), join(installed, part), { recursive: true })
    symlinkSync(resolve("node_modules/valibot"), join(dir, "node_modules/valibot"), "dir")
    cpSync(file, join(dir, basename(file)))
    const compilerOptions = {
      strict: true,
      exactOptionalPropertyTypes: true,
      noUncheckedIndexedAccess: true,
      target: "ES2022",
      module: "NodeNext",
      types: [],
      noEmit: true,
      skipLibCheck: true,
    }
    writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }))
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions }))
    const { stdout } = await run(
      process.execPath,
      [
        resolve("node_modules", compiler, "bin/tsc"),
        "--extendedDiagnostics",
        // Parallel checkers repeat work, so TypeScript 7 counts with one.
        ...(compiler === "typescript" ? ["--singleThreaded"] : []),
      ],
      { cwd: dir },
    )
    return Number(/Instantiations:\s+(\d+)/.exec(stdout)[1])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const budgets = { ts5: 15600, ts6: 15700, typescript: 15750 }
  const rows = {}
  for (const [compiler, label] of Object.entries(compilers)) {
    const count = await instantiations("benchmarks/types.ts", { compiler })
    console.log(label, count, "type instantiations")
    if (count > budgets[compiler]) throw Error(`${label} exceeds ${budgets[compiler]}`)
    rows[label] = { Current: count, Budget: budgets[compiler] }
  }
  checkTable("### Type checking cost", rows)
}
