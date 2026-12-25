import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

import { version } from "esbuild"

import { bundle } from "./bundle.mjs"

// Original ranking, reviewed rows, string projector and the first Standard Schema API.
const baselines = ["14b14d6", "c746100", "e298929", "ceb6286"]

console.log("esbuild", version, "browser ESM, ES2022, gzip -9")
const flows = ["payment", "auto-save"]
function count(sources, revision) {
  let total = 0
  for (const file of sources) {
    const source = revision
      ? execFileSync("git", ["show", revision + ":" + file], { encoding: "utf8" })
      : readFileSync(file, "utf8")
    const characters = source.replace(/\s/g, "").length
    total += characters
    console.log(revision ?? "current", file, characters, "non-whitespace characters")
  }
  return total
}

if (process.argv.includes("--baseline")) {
  for (const revision of baselines) {
    const total = count(
      flows.map((name) => "examples/" + name + ".ts"),
      revision,
    )
    console.log(revision, total, "combined characters")
  }
}
for (const [style, prefix] of Object.entries({
  explicit: "benchmarks/table-",
  inferred: "examples/",
})) {
  const sources = flows.map((name) => prefix + name + ".ts")
  const characters = count(sources)
  const { gzip } = await bundle(sources.map((file) => 'export * from "./' + file + '"').join("\n"))
  console.log(style, characters, "combined characters", gzip, "combined gzip bytes")
}

const { gzip, modules } = await bundle(`
  import { machine } from "@understudy-build/fsm"
  export const door = machine("locked", {
    locked: { unlock: "closed" },
    closed: { open: "open", lock: "locked" },
    open: { close: "closed" },
  })
`)
for (const name of ["actor", "work", "verify"])
  assert(!modules.includes(name + ".js"), "Unexpected module " + name)
console.log("machine door", gzip, "gzipped bytes")
