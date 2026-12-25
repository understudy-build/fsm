import assert from "node:assert/strict"
import { resolve } from "node:path"

import { bundle } from "./bundle.mjs"
// Compare the same consumer against two compiled packages on the same host.
// Run separately from the suite so concurrent test workers cannot bias timing.
const baseline = process.argv[2]
assert(baseline, "Pass the reference build's dist directory")
const toggle = 'const m=f.machine("off",{off:{flip:"on"},on:{flip:"off"}});'
const parent = toggle + 'const parent=f.machine("open",{open:{item:c.child(m)}});'
const fixtures = {
  machine:
    toggle +
    'let s=m.initial;export function run(n){for(let i=0;i<n;i++)s=m.step(s,"flip");return s.state}',
  actor:
    toggle +
    "const a=f.actor(m);export function run(n){for(let i=0;i<n;i++)a.view.send.flip();return a.get().state}",
  child:
    parent +
    "const a=f.actor(parent);export function run(n){for(let i=0;i<n;i++)a.children.item.view.send.flip();return a.children.item.get().state}",
  position:
    parent +
    'let p=c.position(parent);export function run(n){for(let i=0;i<n;i++)p=p.advance("item",c=>c.next.flip()).position;return p.children.item.state}',
}
for (const [name, source] of Object.entries(fixtures)) {
  const versions = await Promise.all(
    [baseline, "dist"].map(async (path) => {
      const load = (name, file) =>
        `import * as ${name} from ${JSON.stringify(resolve(path, file))};`
      const intro = load("f", "index.js") + load("c", "compose.js")
      const { code } = await bundle(intro + source)
      const { run } = await import(
        "data:text/javascript;base64," + Buffer.from(code).toString("base64") + "#" + path
      )
      assert.equal(run(1), "on")
      assert.equal(run(1), "off")
      return { run, times: [] }
    }),
  )
  const samples = 15,
    iterations = { machine: 500000, actor: 100000, child: 75000, position: 40000 }[name]
  for (let i = 0; i < samples + 4; i++) {
    for (const v of i % 2 ? versions.toReversed() : versions) {
      const t = performance.now()
      const result = v.run(iterations)
      const elapsed = performance.now() - t
      assert.equal(result, "off")
      if (i >= 4) v.times.push(elapsed)
    }
  }
  const [a, b] = versions.map((v) => v.times.sort((a, b) => a - b)[samples >> 1])
  console.log(
    name,
    Math.round((iterations * 1000) / a),
    "→",
    Math.round((iterations * 1000) / b),
    "steps/s",
    ((a / b - 1) * 100).toFixed(1) + "%",
  )
  // Report small changes, but fail only outside the noise allowance.
  if (a / b < 0.95) process.exitCode = 1
}
