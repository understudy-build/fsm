import assert from "node:assert/strict"

import { bundle } from "./bundle.mjs"

const imports = `
  import * as f from "@understudy-build/fsm"
  import * as c from "@understudy-build/fsm/compose"
  import { snapshot } from "@understudy-build/fsm/persist"
`
const toggle = 'const m=f.machine("off",{off:{flip:"on"},on:{flip:"off"}});'
const parent = toggle + 'const parent=f.machine("open",{open:{item:c.child(m)}});'
const loader = `
  const m=f.machine("idle",{idle:{load:"busy"},busy:{read:f.task({done:"idle",fail:"idle"})}});
  const a=f.actor(m,{tasks:{read:async()=>{}}});
`

// Each `run` repeats one operation n times, an even count, and returns the state that proves it.
const operations = {
  "Declare a machine": {
    end: "off",
    source: `export function run(n){let m;for(let i=0;i<n;i++)${toggle.replace("const m", "m")}return m.initial.state}`,
  },
  "Step a machine": {
    end: "off",
    source:
      toggle +
      'let s=m.initial;export function run(n){for(let i=0;i<n;i++)s=m.step(s,"flip");return s.state}',
  },
  "Start and stop an actor": {
    end: "off",
    source:
      toggle +
      "export function run(n){let a;for(let i=0;i<n;i++){a=f.actor(m);a.stop()}return a.get().state}",
  },
  "Send to an actor": {
    end: "off",
    source:
      toggle +
      "const a=f.actor(m);export function run(n){for(let i=0;i<n;i++)a.view.send.flip();return a.get().state}",
  },
  "Send with 10 subscribers": {
    end: "off",
    source:
      toggle +
      "const a=f.actor(m);let seen=0;for(let i=0;i<10;i++)a.subscribe(()=>{seen++});export function run(n){for(let i=0;i<n;i++)a.view.send.flip();return a.get().state}",
  },
  "Send to a child": {
    end: "off",
    source:
      parent +
      "const a=f.actor(parent);export function run(n){for(let i=0;i<n;i++)a.children.item.view.send.flip();return a.children.item.get().state}",
  },
  "Send to 8 regions": {
    end: "off",
    source:
      toggle +
      'const a=f.actor(f.machine("on",{on:c.parallel(Object.fromEntries(Array.from({length:8},(_,i)=>["r"+i,m])))}));export function run(n){for(let i=0;i<n;i++)a.view.send.flip();return a.get().data.r7.state}',
  },
  "Advance a position": {
    end: "off",
    source:
      parent +
      'let p=c.position(parent);export function run(n){for(let i=0;i<n;i++)p=p.advance("item",c=>c.next.flip()).position;return p.children.item.state}',
  },
  "Run a task": {
    end: "idle",
    source:
      loader +
      "export async function run(n){for(let i=0;i<n;i++)await a.view.send.load().settled;return a.get().state}",
  },
  "Save and restore": {
    end: "off",
    source:
      toggle +
      "const codec=snapshot(m);export function run(n){let s=m.initial;for(let i=0;i<n;i++)s=codec.restore(codec.save(s).value).value;return s.state}",
  },
}

const middle = (values) => {
  const sorted = values.toSorted((a, b) => a - b)
  return (at) => sorted[Math.round(at * (sorted.length - 1))]
}

/** Find the even count whose repetition takes long enough to time. */
async function calibrate(run, milliseconds) {
  for (let n = 32; ; n *= 2) {
    const start = performance.now()
    await run(n)
    if (performance.now() - start >= milliseconds) return n
  }
}

async function load(source, root) {
  const { code } = await bundle(imports + source, { root })
  // A fresh URL gives each round its own module, so one unlucky compilation cannot decide a result.
  return (round) =>
    import(
      "data:text/javascript;base64," + Buffer.from(code).toString("base64") + `#${root}${round}`
    )
}

/**
 * Time common operations on the package built in `reference` and on the one built here. Both run
 * the same consumer in alternating order. Run it on an idle machine.
 */
export async function compare(reference, { rounds = 15, samples = 7, milliseconds = 6 } = {}) {
  const results = []
  for (const [name, { end, source }] of Object.entries(operations)) {
    const sides = await Promise.all([reference, "."].map((root) => load(source, root)))
    const n = await calibrate((await sides[0]("calibrate")).run, milliseconds)
    const times = [[], []]
    const ratios = []
    for (let round = 0; round < rounds; round++) {
      const runs = []
      for (const side of sides) runs.push((await side(round)).run)
      const fastest = [Infinity, Infinity]
      for (let sample = -2; sample < samples; sample++) {
        for (const index of (sample + round) % 2 ? [1, 0] : [0, 1]) {
          const start = performance.now()
          const state = await runs[index](n)
          const elapsed = performance.now() - start
          assert.equal(state, end, name)
          if (sample >= 0) fastest[index] = Math.min(fastest[index], elapsed)
        }
      }
      // The fastest sample has the least interference from the rest of the host.
      for (const index of [0, 1]) times[index].push((fastest[index] * 1e6) / n)
      ratios.push(fastest[1] / fastest[0] - 1)
    }
    const ratio = middle(ratios)
    results.push({
      name,
      before: middle(times[0])(0.5),
      after: middle(times[1])(0.5),
      change: ratio(0.5),
      low: ratio(0.1),
      high: ratio(0.9),
    })
  }
  return results
}

if (import.meta.main) {
  const reference = process.argv[2]
  assert(reference, "Pass a checkout of the reference revision, after building it")
  const percent = (value) => (value * 100).toFixed(1) + "%"
  for (const { name, before, after, change, low, high } of await compare(reference)) {
    const range = `(${percent(low)} to ${percent(high)})`
    console.log(
      name.padEnd(26),
      Math.round(before),
      "→",
      Math.round(after),
      "ns",
      percent(change),
      range,
    )
    if (low > 0.05) process.exitCode = 1
  }
}
