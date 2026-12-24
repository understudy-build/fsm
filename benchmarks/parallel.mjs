import assert from "node:assert/strict"
import { resolve } from "node:path"
import { setImmediate } from "node:timers/promises"
import { pathToFileURL } from "node:url"

// Run after building. Pass a second build's dist directory for a matched baseline.
process.env.NODE_ENV = "production"
async function load(path) {
  const file = (name) => import(pathToFileURL(resolve(path, name)).href)
  const { machine, actor, to } = await file("index.js")
  const { parallel } = await file("compose.js")
  return (count) => {
    const members = Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        "r" + index,
        machine("on", { on: { ["local" + index]: to("on"), broadcast: to("on") } }),
      ]),
    )
    const compile = () => machine("open", { open: parallel(members) })
    const app = actor(compile())
    const send = () => app.view.send.broadcast()
    const before = app.view.children
    assert.equal(send().status, "accepted")
    const after = app.view.children
    for (const name of Object.keys(members)) {
      assert.notEqual(before[name], after[name])
      assert.equal(before[name].send.broadcast().status, "stale")
    }
    return { compile, send, stop: app.stop }
  }
}

const builds = [await load("dist")]
if (process.argv[2]) builds.unshift(await load(process.argv[2]))
console.log(
  "Median µs per operation, Node",
  process.version,
  builds.length > 1 ? "baseline / current" : "current",
)
for (const count of [4, 32, 128]) {
  const runs = builds.map((create) => create(count))
  const iterations = Math.max(8, Math.round(400 / count))
  for (const operation of ["compile", "send"]) {
    const samples = runs.map(() => [])
    for (let round = 0; round < 30; round++) {
      // Alternate the builds and let each mailbox finish its turn between samples.
      for (let i = 0; i < runs.length; i++) {
        const index = (round + i) % runs.length
        const run = runs[index][operation]
        const start = performance.now()
        for (let j = 0; j < iterations; j++) run()
        const elapsed = performance.now() - start
        if (round >= 5) samples[index].push((elapsed * 1000) / iterations)
        await setImmediate()
      }
    }
    const median = samples.map((values) => values.sort((a, b) => a - b)[12].toFixed(2))
    console.log(count, operation, median.join(" / "))
  }
  for (const run of runs) run.stop()
}
