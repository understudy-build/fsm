import * as v from "valibot"
import { expect, expectTypeOf, it } from "vitest"

import { player } from "../examples/overlay.js"
import { child, history, nest, parallel } from "../src/compose.js"
import * as f from "../src/index.js"
import * as persist from "../src/persist.js"
import {
  analyze,
  explore,
  interleave,
  mermaid,
  simulate,
  verify,
  virtualClock,
} from "../src/verify.js"
import { emit } from "../src/workflow.js"

const upload = f.machine("idle", {
  idle: { start: "sending" },
  sending: {
    send: f.task(f.data<string>, { done: f.to("sent", (_, name) => name), fail: "idle" }),
    cancel: "idle",
  },
  sent: f.schema(v.string()),
})
const lock = f.machine("open", { open: { start: "shut" }, shut: { cancel: "open" } })
const desk = f.machine("on", {
  on: parallel({ upload, lock })({ close: "off" }),
  off: { open: "on" },
})

it("finds a combination of regions that breaks a rule, and the events that lead to it", () => {
  const rules = {
    events: ["play", "pause", "stall", "ready", "move", { type: "seek", data: 1 }] as const,
    invariants: {
      pinned: ({ data }: f.StateOf<typeof player>) =>
        (data.playback.state === "paused") === (data.controls.state === "pinned"),
    },
  }
  expect(
    verify(player, { ...rules, events: [...rules.events, { type: "controls.hide.after" }] }),
  ).toMatchObject({
    status: "checked",
    states: 10,
  })
  const loose = f.machine("on", {
    on: parallel({
      lock,
      upload: f.machine("idle", { idle: { start: "busy" }, busy: { stop: "idle" } }),
    }),
  })
  expect(
    verify(loose, {
      invariants: {
        both: ({ data }) => data.lock.state === "open" || data.upload.state === "busy",
      },
    }),
  ).toMatchObject({
    status: "broken",
    invariant: "both",
    trace: [{ type: "start" }, { type: "stop" }],
  })
  expect(interleave(player, { lanes: [[{ type: "play" }], [{ type: "move" }]] })).toMatchObject({
    status: "same",
  })
  expect(analyze(desk)).toMatchObject({ unreachable: [], terminal: [] })
  expect(mermaid(player)).toContain("s0 --> s0 : seek (stay)")
})

it("controls the work of a region by its name, and replays it", () => {
  const run = simulate(desk)
  run.send("start")
  const sending = run.children.upload!
  expect(sending.pending).toHaveLength(1)
  sending.job("send").resolve("file")
  expect(run.get()).toEqual({
    state: "on",
    data: { upload: { state: "sent", data: "file" }, lock: { state: "shut" } },
  })
  run.children.lock!.send("cancel")
  expect(sending.steps.map(({ step }) => step.status)).toEqual(["accepted", "accepted"])
  expect(simulate(desk, run.trace).get()).toEqual(run.get())
  run.send("close")
  expect(run.children.upload).toBeUndefined()
  run.send("open")
  expect(run.children.upload!.get()).toEqual({ state: "idle" })
})

it("explores tasks and events of every region together", () => {
  const report = explore(desk, {
    events: ["start", "cancel", "close", "open"],
    tasks: {},
    children: {
      upload: { events: [], tasks: { send: [{ value: "file" }, { error: "offline" }] } },
      lock: { events: [], tasks: {} },
    },
    invariants: {
      never: (run) =>
        run.children.upload?.get().state !== "sent" || run.children.lock?.get().state === "open",
    },
  })
  expect(report).toMatchObject({
    status: "broken",
    trace: [{ kind: "send" }, { kind: "child", name: "upload" }],
  })
})

it("saves both regions as one snapshot, and rejects a snapshot that no region accepts", () => {
  const codec = persist.snapshot(desk)
  const app = f.actor(desk, { children: { upload: { tasks: { send: async () => "file" } } } })
  app.view.send.start?.()
  const saved = codec.save(app.get())
  if (saved.status !== "ok") throw Error(saved.status)
  app.stop()
  const restored = codec.restore(saved.value)
  if (restored.status !== "ok") throw Error(restored.status)
  expectTypeOf(restored.value).toEqualTypeOf<f.StateOf<typeof desk>>()
  const calls: unknown[] = []
  const next = f.actor(desk, {
    initial: restored.value,
    children: {
      upload: { tasks: { send: (_, { signal }) => (calls.push(signal), new Promise(() => {})) } },
    },
  })
  expect(next.get()).toEqual({
    state: "on",
    data: { upload: { state: "sending" }, lock: { state: "shut" } },
  })
  expect(calls).toHaveLength(1)
  next.stop()

  const file = (data: unknown) => JSON.stringify({ version: 1, value: { state: "on", data } })
  const shut = { state: "shut" }
  const issue = (data: unknown) => {
    const result = codec.restore(file(data))
    return result.status === "invalid" ? result.issues[0]?.path : result.status
  }
  expect(issue({ upload: { state: "sent", data: 4 }, lock: shut })).toEqual([
    "data",
    "upload",
    "data",
  ])
  expect(issue({ upload: { state: "gone" }, lock: shut })).toEqual(["data", "upload", "state"])
  expect(issue({ lock: shut })).toEqual(["data", "upload", "state"])
  expect(issue({ upload: { state: "idle" }, lock: shut, door: shut })).toEqual(["data", "door"])
  expect(issue("on")).toEqual(["data", "upload", "state"])
})

it("needs a schema for a state whose regions store unchecked data", () => {
  // @ts-expect-error The playback region stores its position without a schema
  expect(() => persist.snapshot(player)).toThrow('Missing state schema "on.playback.paused"')
  const clip = <const K extends string>(state: K) =>
    v.strictObject({ state: v.literal(state), data: v.strictObject({ at: v.number() }) })
  const codec = persist.snapshot(player, {
    states: {
      on: v.strictObject({
        playback: v.variant("state", [clip("paused"), clip("playing"), clip("buffering")]),
        controls: v.variant("state", [
          v.strictObject({ state: v.literal("pinned") }),
          v.strictObject({ state: v.literal("visible") }),
          v.strictObject({ state: v.literal("hidden") }),
        ]),
      }),
    },
  })
  const saved = codec.save(player.initial)
  expect(saved.status === "ok" && codec.restore(saved.value)).toEqual({
    status: "ok",
    value: player.initial,
  })
})

it("saves regions beside a child, and the regions that history remembers", () => {
  const note = f.machine("draft", { draft: { publish: "live" }, live: {} })
  const page = f.machine("on", { on: parallel({ upload, lock })({ note: child(note) }) })
  const codec = persist.tree(page)
  const options = { children: { upload: { tasks: { send: async () => "file" } } } }
  const app = f.actor(page, options)
  app.children.lock!.attempt("start")
  app.children.note!.view.send.publish?.()
  const saved = codec.save(app)
  if (saved.status !== "ok") throw Error(saved.status)
  app.stop()
  const restored = codec.restore(saved.value)
  if (restored.status !== "ok") throw Error(restored.status)
  const next = f.actor(page, { ...options, restore: restored.value })
  expect(next.children.note!.get().state).toBe("live")
  expect(next.children.lock!.get().state).toBe("shut")
  next.stop()

  const shown = f.machine("shown", {
    shown: nest("live", { live: parallel({ lock }) })({ hide: "gone" }),
    gone: { show: history("shown") },
  })
  const begun = shown.step(shown.initial, "start")
  if (begun.status !== "accepted") throw Error(begun.status)
  const gone = shown.step(begun, "hide")
  const past = persist.snapshot(shown)
  const kept = past.save(gone)
  if (kept.status !== "ok") throw Error(kept.status)
  const back = past.restore(kept.value)
  if (back.status !== "ok") throw Error(back.status)
  expect(shown.attempt(back.value, "show")).toMatchObject({ data: { lock: { state: "shut" } } })
})

it("writes each commit of a region through a persister", () => {
  const map = new Map<string, string>()
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  }
  const store = persist.persister(storage, persist.snapshot(desk))
  const clock = virtualClock()
  const app = f.actor(desk, {
    clock,
    children: { upload: { tasks: { send: async () => "file" } } },
  })
  const leave = store.attach(app, "desk")
  app.children.lock!.view.send.start?.()
  expect(store.load("desk")).toEqual({ status: "ok", value: app.get() })
  leave()
  app.stop()
})

it("collects the outputs of every region in a simulation", () => {
  const bell = f.machine("off", {
    off: { press: f.to("on", () => emit(undefined, "ding")) },
    on: {},
  })
  const buzzer = f.machine("off", {
    off: { press: f.to("on", () => emit(undefined, "bzz")) },
    on: {},
  })
  const sim = simulate(
    f.machine("door", {
      door: parallel({ bell, buzzer })({
        reset: f.stay(() => ({ bell: { state: "off" }, buzzer: { state: "off" } })),
      }),
    }),
  )
  sim.send("press")
  sim.send("reset")
  expect(sim.outputs).toEqual(["ding", "bzz"])
  expect(sim.children.bell!.outputs).toEqual(["ding"])
})
