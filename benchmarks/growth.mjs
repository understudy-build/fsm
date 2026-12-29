import assert from "node:assert/strict"
import { resolve } from "node:path"
import { setImmediate } from "node:timers/promises"
import { pathToFileURL } from "node:url"

// How the time of an operation grows with the size of the application. Run after building.
process.env.NODE_ENV = "production"
const load = (name) => import(pathToFileURL(resolve("dist", name)).href)
const { actor, machine, on, data, stay, to } = await load("index.js")
const { child, parallel } = await load("compose.js")
const { deadline, watch } = await load("activities.js")

const toggle = machine("off", { off: { flip: "on" }, on: { flip: "off" } })
const range = (length) => Array.from({ length }, (_, index) => index)
const ring = (n) =>
  machine("s0", Object.fromEntries(range(n).map((i) => ["s" + i, { next: `s${(i + 1) % n}` }])))
function family(n) {
  const app = actor(
    machine(
      { state: "open", data: { ids: range(n) } },
      { open: on(data, { items: child(toggle).each("ids", {}), touch: stay((now) => now) }) },
    ),
  )
  assert.equal(app.children.items.size, n)
  return app
}
const desk = (n) =>
  actor(
    machine("on", {
      on: parallel(
        Object.fromEntries(
          range(n).map((i) => [
            "r" + i,
            machine("on", { on: { ["own" + i]: to("on"), all: to("on") } }),
          ]),
        ),
      ),
    }),
  )

/** `power` is the budget: 0 for a time that does not depend on n, 1 for one in proportion to it. */
const operations = {
  "Send to one of n actors on a screen": {
    power: 0,
    prepare(n) {
      const apps = range(n).map(() => actor(toggle))
      for (const app of apps) app.subscribe(() => {})
      return () => apps[n >> 1].view.send.flip()
    },
  },
  "Send to an actor with n subscribers": {
    power: 1,
    prepare(n) {
      const app = actor(toggle)
      for (const _ of range(n)) app.subscribe(() => {})
      return () => app.view.send.flip()
    },
  },
  "Send in a machine with n states": {
    power: 0,
    prepare(n) {
      const app = actor(ring(n))
      return () => app.view.send.next()
    },
  },
  "Send to one of n children": {
    power: 0,
    prepare(n) {
      const item = family(n).children.items.get(n >> 1)
      return () => item.view.send.flip()
    },
  },
  "Send to one of n children and render the parent": {
    power: 1,
    prepare(n) {
      const app = family(n)
      const item = app.children.items.get(n >> 1)
      return () => {
        item.view.send.flip()
        return app.view.children.items
      }
    },
  },
  "Stay in a state with n children": {
    power: 1,
    prepare(n) {
      const app = family(n)
      return () => app.view.send.touch()
    },
  },
  "Stay in a state with a watch of n keys": {
    power: 1,
    prepare(n) {
      const app = actor(
        machine(
          { state: "open", data: { ids: range(n) } },
          { open: on(data, { feed: watch("ids", {}), touch: stay((now) => ({ ...now })) }) },
        ),
        { watch: { feed() {} } },
      )
      return () => app.view.send.touch()
    },
  },
  "Fire n overdue timers": {
    power: 1,
    prepare(n) {
      const late = machine("late", { late: { expire: deadline(() => 5, "over") }, over: {} })
      return () => {
        const turns = []
        const clock = { now: 10, schedule: (_, fire) => (turns.push(fire), () => {}) }
        for (const _ of range(n)) actor(late, { clock })
        for (const fire of turns) fire()
      }
    },
  },
  "Send to one of n regions": {
    power: 1,
    prepare(n) {
      const app = desk(n)
      return () => app.view.send["own" + (n >> 1)]()
    },
  },
  "Send to all of n regions": {
    power: 1,
    prepare(n) {
      const app = desk(n)
      return () => app.view.send.all()
    },
  },
  "Declare a machine with n states": { power: 1, prepare: (n) => () => ring(n) },
  "Start and stop an actor with n children": {
    power: 1,
    prepare: (n) => () => family(n).stop(),
  },
}

// Past about 1,000 keys V8 stores an object as a hash table, and copying it takes 100 times as long.
// The data of the regions is such an object, so stay well below that.
const sizes = [16, 128, 800]
async function time(run) {
  let count = 1
  for (;;) {
    const start = performance.now()
    for (let i = 0; i < count; i++) run()
    if (performance.now() - start >= 4) break
    count *= 2
  }
  let fastest = Infinity
  for (let sample = 0; sample < 25; sample++) {
    // Let the actors finish their turn.
    await setImmediate()
    const start = performance.now()
    for (let i = 0; i < count; i++) run()
    // The fastest sample has the least interference from the rest of the host.
    fastest = Math.min(fastest, ((performance.now() - start) * 1e6) / count)
  }
  return fastest
}

const show = (ns) => (ns < 10_000 ? `${Math.round(ns)} ns` : `${Math.round(ns / 1_000)} µs`)
console.log("| Operation |", sizes.map((n) => `n = ${n}`).join(" | "), "| Growth |")
console.log("| --- |", [...sizes, 0].map(() => "---:").join(" | "), "|")
for (const [name, { power, prepare }] of Object.entries(operations)) {
  let times = sizes.map(() => Infinity)
  let growth = Infinity
  // Noise only adds time, so an operation over its budget gets two more tries, and the fastest count.
  for (let tries = 3; tries && growth > power + 0.35; tries--) {
    const again = []
    for (const n of sizes) again.push(await time(prepare(n)))
    times = times.map((fastest, index) => Math.min(fastest, again[index]))
    // The exponent over the last step, where the fixed cost matters least.
    growth = Math.log(times.at(-1) / times.at(-2)) / Math.log(sizes.at(-1) / sizes.at(-2))
  }
  console.log(`| ${name} |`, times.map(show).join(" | "), `| n^${growth.toFixed(2)} |`)
  if (growth > power + 0.35) {
    console.error(`${name} grows faster than n^${power}`)
    process.exitCode = 1
  }
}
