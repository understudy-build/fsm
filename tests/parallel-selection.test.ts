import { expect, it } from "vitest"

import { watch } from "../src/activities.js"
import { observe, parallel } from "../src/compose.js"
import * as f from "../src/index.js"
import { when } from "../src/workflow.js"

it("starts exactly the keyed streams selected by the event, even with a one-shot iterable", () => {
  const rooms = f.machine("idle", {
    idle: { join: "active" },
    active: f.on(f.data<{ rooms: Iterable<string> }>, {
      channels: watch("rooms", {}),
    }),
  })
  const model = f.machine("online", { online: parallel({ rooms }) })
  const joined: string[] = []
  const app = f.actor(model, {
    children: { rooms: { watch: { channels: (room) => void joined.push(room) } } },
  })
  app.view.send.join({ rooms: ["first", "second"].values() })
  expect(joined).toEqual(["first", "second"])
  app.stop()
})

it("selects only the regions that move, once each, including on entry and under nesting", () => {
  const selected: string[] = []
  function listen(name: string) {
    return watch({
      when() {
        selected.push(name + " guard")
        return true
      },
      key() {
        selected.push(name + " key")
        return name
      },
    })
  }
  const left = f.machine("on", { on: { left: f.to("on"), listen: listen("left") } })
  const right = f.machine("on", { on: { right: f.to("on"), listen: listen("right") } })
  const both = f.machine("on", { on: parallel({ left, right }) })
  const model = f.machine("off", { off: { open: "on" }, on: parallel({ both }) })
  const service = { watch: { listen: () => {} } }
  const app = f.actor(model, {
    children: { both: { children: { left: service, right: service } } },
  })
  expect(model.attempt("off", "open").status).toBe("accepted")
  expect(selected).toEqual([])
  app.view.send.open?.()
  expect(selected).toEqual(["left guard", "left key", "right guard", "right key"])
  selected.length = 0
  app.attempt("left")
  expect(selected).toEqual(["left guard", "left key"])
  app.stop()
})

it("keeps all siblings on their old keys when a later selector fails, then accepts a retry", () => {
  let broken = true
  const side = (name: string) =>
    f.machine(
      { state: "open", data: 0 },
      {
        open: f.on(f.data<number>, {
          edit: f.stay(),
          listen: watch({
            key: (id) => {
              if (id === 1 && name === "right" && broken) throw Error("offline")
              return id
            },
          }),
        }),
      },
    )
  const model = f.machine("on", { on: parallel({ left: side("left"), right: side("right") }) })
  const log: string[] = []
  const listen = (id: number) => {
    log.push("start " + id)
    return () => void log.push("stop " + id)
  }
  const service = { watch: { listen } }
  const app = f.actor(model, { children: { left: service, right: service } })
  const before = app.view
  expect(() => before.send.edit(1)).toThrow("offline")
  expect(app.view).toBe(before)
  expect(log).toEqual(["start 0", "start 0"])
  broken = false
  before.send.edit(1)
  expect(log).toEqual(["start 0", "start 0", "stop 0", "stop 0", "start 1", "start 1"])
  app.stop()
})

it("leaves all startup services cold until every region has selected its work", () => {
  const first = f.machine("on", { on: { start: watch({}) } })
  const later = f.machine("on", { on: { invalid: watch(() => [NaN], {}) } })
  const model = f.machine("on", { on: parallel({ first, later }) })
  const starts: string[] = []
  const app = f.actor(model, {
    run: "observed",
    children: {
      first: { watch: { start: () => void starts.push("start") } },
      later: { watch: { invalid: () => {} } },
    },
  })
  expect(() => app.subscribe(() => {})).toThrow(/Work keys/)
  expect(starts).toEqual([])
  app.stop()
})

it("skips a region's work if an automatic transition immediately leaves its owner", async () => {
  const load = f.machine("idle", {
    idle: { go: "busy" },
    busy: {
      run: f.task({
        when: () => {
          throw Error("left")
        },
        done: "idle",
        fail: "idle",
      }),
    },
  })
  const model = f.machine("on", {
    on: parallel({ load })({ leave: when(({ load }) => load.state === "busy", "off") }),
    off: {},
  })
  const app = f.actor(model, { children: { load: { tasks: { run: async () => {} } } } })
  const click = app.children.load!.view.send.go!()
  expect(app.get().state).toBe("off")
  expect(await click.tasks.run).toEqual({ status: "cancelled" })
  app.stop()
})

it("isolates a region's decision from a pure preview of the same snapshot", () => {
  const count = f.machine(
    { state: "counting", data: 0 },
    { counting: f.on(f.data<number>, { bump: f.stay((value) => value + 1) }) },
  )
  let preview: (() => void) | undefined
  const model = f.machine("on", {
    on: parallel({ count })({
      leave: when(() => {
        preview?.()
        return false
      }, "off"),
    }),
    off: {},
  })
  const app = f.actor(model)
  const { bump } = app.children.count!.view.send
  preview = () => {
    preview = undefined
    model.attempt(app.get(), "bump")
  }
  expect(bump()).toMatchObject({ kind: "stay" })
  expect(bump().status).toBe("accepted")
  expect(app.children.count!.get().data).toBe(2)
  app.stop()
})

it("aborts every departing region before delivering nested subscriptions", () => {
  const pulse = f.machine("on", { on: { end: "off", listen: watch({}) }, off: {} })
  const panel = f.machine("open", { open: parallel({ pulse }) })
  const model = f.machine("on", { on: parallel({ panel, sibling: pulse }) })
  const log: string[] = []
  const service = (name: string) => ({ watch: { listen: () => () => void log.push(name) } })
  const app = f.actor(model, {
    children: {
      panel: { children: { pulse: service("pulse") } },
      sibling: service("sibling"),
    },
  })
  app.children.panel!.children.pulse!.subscribe(() => log.push("observed"))
  app.view.send.end()
  expect(log).toEqual(["pulse", "sibling", "observed"])
  app.stop()
})

it("settles a shared send from its own region when a nested sibling moves first", async () => {
  const first = f.machine("idle", { idle: { start: "busy" }, busy: {} })
  const nested = f.machine("shown", { shown: parallel({ first }) })
  const second = f.machine("idle", {
    idle: { start: "busy" },
    busy: { load: f.task({ done: "idle", fail: "idle" }) },
  })
  const model = f.machine("on", { on: parallel({ nested, second }) })
  const app = f.actor(model, { children: { second: { tasks: { load: async () => {} } } } })
  const click = app.children.second!.view.send.start!()
  expect(click.status).toBe("accepted")
  expect(await click.tasks.load).toMatchObject({ status: "done" })
  app.stop()
})

it("previews a nested action in one pass, including a sibling's veto", () => {
  let checks = 0
  const chart = f.machine("live", {
    live: {
      open: f.stay(() => {
        checks++
      }),
    },
  })
  const panel = f.machine("open", { open: parallel({ chart }) })
  const lock = f.machine("shut", { shut: { open: f.stay(() => f.refuse("locked")) } })
  const app = f.actor(f.machine("on", { on: parallel({ panel, lock }) }))
  expect(app.children.panel!.children.chart!.can("open")).toBe(false)
  expect(checks).toBe(1)
  app.stop()
})

it("treats inherited property names as independent region and event names", () => {
  const door = f.machine("open", { open: { ["__proto__"]: "closed" }, closed: {} })
  const model = f.machine("on", { on: parallel({ ["__proto__"]: door, constructor: door }) })
  const app = f.actor(model)
  expect(app.view.send.__proto__().status).toBe("accepted")
  expect(app.get().data.__proto__.state).toBe("closed")
  expect(app.children.constructor!.get().state).toBe("closed")
  app.stop()
})

it("keeps a sibling's private replies out of a public broadcast with the same spelling", async () => {
  const request = f.machine("loading", {
    loading: { load: f.task({ done: "ready", fail: "failed" }) },
    ready: {},
    failed: {},
  })
  const log = f.machine("empty", { empty: { "load.done": "recorded" }, recorded: {} })
  const model = f.machine("open", { open: parallel({ request, log }) })
  const load = Promise.withResolvers<void>()
  const app = f.actor(model, { children: { request: { tasks: { load: () => load.promise } } } })
  app.view.send["load.done"]()
  expect(app.get().data.log.state).toBe("recorded")
  expect(app.get().data.request.state).toBe("loading")
  load.resolve()
  await expect.poll(() => app.get().data.request.state).toBe("ready")
  app.stop()
})

it("keeps every published dictionary immutable across a broadcast and an unrelated move", () => {
  const door = f.machine("open", { open: { lock: "locked" }, locked: { unlock: "open" } })
  const lamp = f.machine("lit", { lit: { lock: "dark" }, dark: {} })
  const app = f.actor(f.machine("on", { on: parallel({ door, lamp }) }))
  const source = observe(app)
  const snapshots = [source.get()]
  const leave = source.subscribe(() => snapshots.push(source.get()))
  app.view.send.lock()
  app.view.send.unlock()
  expect(snapshots.map(({ children }) => [children.door.state, children.lamp.state])).toEqual([
    ["open", "lit"],
    ["locked", "dark"],
    ["open", "dark"],
  ])
  expect(snapshots[1]!.children.lamp).toBe(snapshots[2]!.children.lamp)
  expect(source.get()).toBe(snapshots[2])
  leave()
  app.stop()
})

it("never lends a new visit's descendants to a closed region handle", () => {
  const door = f.machine("open", { open: { lock: "locked" }, locked: {} })
  const panel = f.machine("on", { on: parallel({ door }) })
  const model = f.machine("shown", {
    shown: parallel({ panel })({ hide: "hidden" }),
    hidden: { show: "shown" },
  })
  const app = f.actor(model)
  const old = app.children.panel!
  const first = old.children.door!
  expect(Object.keys(old.children)).toEqual(["door"])
  const snapshot = old.view
  app.view.send.hide?.()
  app.view.send.show?.()
  expect(old.children.door).toBe(first)
  expect(old.view).toBe(snapshot)
  expect(old.view.children.door.send.lock!().status).toBe("stale")
  expect(app.children.panel!.children.door!.get().state).toBe("open")
  app.stop()
})
