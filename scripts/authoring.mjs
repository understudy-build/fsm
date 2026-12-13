import { readFileSync } from "node:fs"
import { version } from "esbuild"
import { bundle } from "./bundle.mjs"
import assert from "node:assert/strict"

console.log("esbuild", version, "browser ESM, ES2022, gzip -9")
const flows = ["payment", "auto-save"]
for (const [style, prefix] of Object.entries({
  explicit: "benchmarks/table-",
  inferred: "examples/",
})) {
  const sources = flows.map((name) => prefix + name + ".ts")
  let characters = 0
  for (const file of sources) {
    const source = readFileSync(file, "utf8")
    const nonspace = source.replace(/\s/g, "").length
    characters += nonspace
    console.log(file, nonspace, "non-whitespace characters")
  }
  const { gzip } = await bundle(sources.map((file) => 'export * from "./' + file + '"').join("\n"))
  console.log(style, characters, "combined characters", gzip, "combined gzip bytes")
}

const { gzip, modules } = await bundle(`
  import { machine } from "@local/fsm"
  export const door = machine("locked", {
    locked: { unlock: "closed" },
    closed: { open: "open", lock: "locked" },
    open: { close: "closed" },
  })
`)
for (const name of ["actor", "work", "verify"])
  assert(!modules.includes(name + ".js"), "Unexpected module " + name)
console.log("machine door", gzip, "gzipped bytes")
