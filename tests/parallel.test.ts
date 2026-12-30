import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"

import { describe, expect, expectTypeOf, it } from "vitest"

import { controls, playback, player } from "../examples/overlay.js"
import { watch } from "../src/activities.js"
import {
  child,
  group,
  history,
  nest,
  observe,
  parallel,
  position,
  type RegionData,
} from "../src/compose.js"
import * as f from "../src/index.js"
import { virtualClock } from "../src/verify.js"
import { emit, waitFor, when } from "../src/workflow.js"

type Shown = ReturnType<typeof open>["app"]
const show = ({ data }: ReturnType<Shown["get"]>) =>
  `${data.playback.state} ${data.playback.data.at} ${data.controls.state}`

function open() {
  const clock = virtualClock()
  const app = f.actor(player, { clock })
  const seen: string[] = []
  app.subscribe((state) => seen.push(show(state)))
  return { app, clock, seen }
}

describe("the player", () => {
  it("moves both regions on play and pause, and tells subscribers once", () => {
    const { app, clock, seen } = open()
    app.view.send.play()
    clock.advance(3000)
    app.view.send.pause()
    expect(seen).toEqual(["playing 0 visible", "playing 0 hidden", "paused 0 pinned"])
  })

  it("keeps the controls and their deadline while the video stalls", () => {
    const { app, clock } = open()
    app.view.send.play()
    clock.advance(1000)
    app.view.send.stall()
    clock.advance(1000)
    app.view.send.ready()
    clock.advance(999)
    expect(show(app.get())).toBe("playing 0 visible")
    clock.advance(1)
    expect(show(app.get())).toBe("playing 0 hidden")
  })

  it("restarts the delay on move, and leaves the playback region alone", () => {
    const { app, clock } = open()
    app.view.send.play()
    const { playback } = app.get().data
    clock.advance(2000)
    app.view.send.move()
    clock.advance(2999)
    expect(show(app.get())).toBe("playing 0 visible")
    clock.advance(1)
    expect(show(app.get())).toBe("playing 0 hidden")
    expect(app.get().data.playback).toBe(playback)
  })

  it("seeks without pausing, and shows the controls again", () => {
    const { app, clock, seen } = open()
    app.view.send.play()
    clock.advance(3000)
    app.view.send.seek(42)
    app.view.send.stall()
    clock.advance(2000)
    app.view.send.seek(50)
    clock.advance(2999)
    expect(seen).toEqual([
      "playing 0 visible",
      "playing 0 hidden",
      "playing 42 visible",
      "buffering 42 visible",
      "buffering 50 visible",
    ])
    clock.advance(1)
    expect(show(app.get())).toBe("buffering 50 hidden")
  })

  // Without a refusal or an error, sharing events changes when observers see a move, not the move.
  it("moves each region as its machine would move alone", () => {
    const shared = virtualClock()
    const apart = virtualClock()
    const app = f.actor(player, { clock: shared })
    const video = f.actor(playback, { clock: apart })
    const overlay = f.actor(controls, { clock: apart })
    const events = ["play", "pause", "stall", "ready", "move", "seek"]
    let seed = 7
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let i = 0; i < 2000; i++) {
      const event = { type: events[next(events.length)]!, data: i }
      const ms = next(1500)
      app.attempt(event as never)
      video.attempt(event as never)
      overlay.attempt(event as never)
      shared.advance(ms)
      apart.advance(ms)
      expect(app.get().data).toEqual({ playback: video.get(), controls: overlay.get() })
      expect(shared.next).toBe(apart.next)
    }
  })

  it("answers a region for itself when only its sibling took the event", () => {
    const app = f.actor(player, {
      clock: virtualClock(),
      initial: {
        state: "on",
        data: { playback: { state: "playing", data: { at: 0 } }, controls: { state: "pinned" } },
      },
    })
    expect(app.children.playback!.attempt("play")).toEqual({ status: "ignored" })
    expect(app.get().data.controls.state).toBe("visible")
  })

  it("lets a subscriber of one region send or stop during the commit", () => {
    const { app, clock, seen } = open()
    app.children.controls!.subscribe(({ state }) => {
      if (state === "visible") app.view.send.stall()
      if (state === "pinned") app.stop()
    })
    expect(app.view.send.play().status).toBe("accepted")
    expect(seen).toEqual(["playing 0 visible", "buffering 0 visible"])
    app.view.send.pause()
    expect(show(app.get())).toBe("paused 0 pinned")
    expect(seen).toHaveLength(2)
    expect(clock.pending).toBe(0)
  })

  it("narrows each region in its own view", () => {
    const { app } = open()
    const { playback, controls } = app.view.children
    expect(playback.accepts("stall")).toBe(false)
    if (playback.is("paused")) playback.send.play()
    expect(app.view.children.playback.state).toBe("playing")
    expect(app.view.children.controls.state).toBe("visible")
    expect(controls.state).toBe("pinned")
    expect(app.children.playback!.can("stall")).toBe(true)
    expect(app.can("ready")).toBe(false)
    expect(app.view.send.ready()).toEqual({ status: "ignored" })
  })
})

// A download with real work beside a lock that can refuse to open.
const download = f.machine("idle", {
  idle: { start: "busy" },
  busy: {
    load: f.task(f.data<string>, { done: "ready", fail: "idle" }),
    start: f.to("busy"),
    cancel: "idle",
  },
  ready: f.on(f.data<string>, { start: "busy", cancel: "idle" }),
})
const lock = f.machine(
  { state: "open", data: { uses: 0 } },
  {
    open: f.on(f.data<{ uses: number }>, {
      start: f.stay(({ uses }) => (uses < 2 ? { uses: uses + 1 } : f.refuse("worn"))),
      jam: f.stay((_, reason: string) => {
        throw Error(reason)
      }),
      shut: f.to("shut"),
    }),
    shut: { start: f.stay(() => f.refuse("locked")), free: f.to("open", () => ({ uses: 0 })) },
  },
)
const vault = f.machine("on", {
  on: parallel({ download, lock })({ close: "off" }),
  off: { open: "on" },
})

function jobs() {
  const calls: (PromiseWithResolvers<string> & { signal: AbortSignal })[] = []
  return {
    calls,
    load(_: unknown, { signal }: { signal: AbortSignal }) {
      const call = { ...Promise.withResolvers<string>(), signal }
      calls.push(call)
      return call.promise
    },
  }
}
function openVault(options: { onError?: (cause: unknown) => void } = {}) {
  const { calls, load } = jobs()
  const app = f.actor(vault, { ...options, children: { download: { tasks: { load } } } })
  const states = () => {
    const state = app.get()
    return state.state === "on" ? [state.data.download.state, state.data.lock.state] : []
  }
  return { app, calls, states }
}

describe("one decision", () => {
  it("refuses the whole event when one region does, and starts no work", () => {
    const { app, calls } = openVault()
    app.view.send.shut?.()
    const before = app.get()
    const step = app.view.send.start?.()
    expect(step).toEqual({ status: "refused", reason: "locked" })
    expectTypeOf<Extract<typeof step, { status: "refused" }>["reason"]>().toEqualTypeOf<
      "worn" | "locked"
    >()
    expect(app.get()).toBe(before)
    expect(calls).toHaveLength(0)
    app.stop()
  })

  it("leaves every region as it was when a later one throws", () => {
    const first = f.machine("a", { a: { go: "b" }, b: {} })
    const second = f.machine("a", {
      a: {
        go: f.to("b", () => {
          throw Error("broken")
        }),
      },
      b: {},
    })
    const app = f.actor(f.machine("on", { on: parallel({ first, second }) }))
    const before = app.get()
    const { send } = app.view
    expect(() => send.go()).toThrow("broken")
    expect(app.get()).toBe(before)
    // The sends of this visit still work.
    expect(() => send.go()).toThrow("broken")
    expect(() => app.children.first!.view.send.go?.()).toThrow("broken")
    app.stop()
  })

  it("keeps the running work of a region when the guard of another throws", () => {
    const { calls, load } = jobs()
    const strict = f.machine("calm", {
      calm: { start: "calm2", cancel: "armed" },
      calm2: { cancel: "armed" },
      armed: {
        alarm: f.after(10, "calm"),
        check: f.task(f.data<void>, {
          when: () => {
            throw Error("guard")
          },
          done: "calm",
          fail: "calm",
        }),
      },
    })
    const model = f.machine("on", { on: parallel({ download, strict }) })
    const app = f.actor(model, {
      children: { download: { tasks: { load } }, strict: { tasks: { check: async () => {} } } },
    })
    app.view.send.start()
    const before = app.get()
    expect(() => app.view.send.cancel()).toThrow("guard")
    expect(app.get()).toBe(before)
    expect(calls[0]!.signal.aborted).toBe(false)
    app.stop()
  })

  it("answers ignored when no region is in a state that takes the event", () => {
    const { app } = openVault()
    expect(app.view.send.cancel?.()).toEqual({ status: "ignored" })
    expect(app.can("cancel")).toBe(false)
    app.stop()
  })

  it("delivers outputs in declaration order, after subscribers", () => {
    const bell = (name: string) =>
      f.machine("on", { on: { ring: f.stay(() => emit(undefined, name)) } })
    const seen: string[] = []
    const app = f.actor(f.machine("on", { on: parallel({ b: bell("b"), a: bell("a") }) }), {
      onOutput: (name) => seen.push(name),
    })
    app.subscribe(() => seen.push("commit"))
    expect(app.view.send.ring()).toMatchObject({ outputs: ["b", "a"] })
    expect(seen).toEqual(["commit", "b", "a"])
    app.stop()
  })
})

describe("visits and work", () => {
  it("starts the task of a region, follows it through the root send, and lands its result", async () => {
    const { app, calls, states } = openVault()
    const region = app.children.download!
    const step = region.view.send.start!()
    expect(states()).toEqual(["busy", "open"])
    calls[0]!.resolve("file")
    expect(await step.tasks.load).toEqual({ status: "done", value: "file" })
    expect(region.get()).toEqual({ state: "ready", data: "file" })
    expect(app.get().data).toMatchObject({ lock: { data: { uses: 1 } } })
    app.stop()
  })

  it("keeps the sends of a region when only its sibling moves, and ends them when it moves", () => {
    const { app, states } = openVault()
    const { send } = app.children.download!.view
    app.view.send.shut?.()
    app.view.send.free?.()
    expect(send.start!().status).toBe("accepted")
    expect(send.start!()).toEqual({ status: "stale" })
    expect(states()).toEqual(["busy", "open"])
    app.stop()
  })

  it("keeps a captured root send for the whole visit of the parent state", () => {
    const { app } = openVault()
    const { start, close } = app.view.send as Required<typeof app.view.send>
    expect(start().status).toBe("accepted")
    expect(start().status).toBe("accepted")
    expect(close().status).toBe("accepted")
    expect(start()).toEqual({ status: "stale" })
    app.stop()
  })

  it("drops a late reply from a visit that its region has left", async () => {
    const { app, calls, states } = openVault()
    const step = app.children.download!.view.send.start!()
    app.view.send.cancel?.()
    expect(calls[0]!.signal.aborted).toBe(true)
    calls[0]!.resolve("late")
    expect(await step.tasks.load).toEqual({ status: "cancelled" })
    expect(states()).toEqual(["idle", "open"])
    app.stop()
  })

  it("keeps a task while its sibling moves", async () => {
    const { app, calls, states } = openVault()
    app.view.send.start?.()
    app.view.send.shut?.()
    expect(calls[0]!.signal.aborted).toBe(false)
    calls[0]!.resolve("file")
    await expect.poll(states).toEqual(["ready", "shut"])
    app.stop()
  })

  it("stops the work of every region with the parent state, and with the actor", async () => {
    const { app, calls, states } = openVault()
    const old = app.children.download!
    const step = old.view.send.start!()
    app.view.send.close?.()
    expect(calls[0]!.signal.aborted).toBe(true)
    expect(await step.tasks.load).toEqual({ status: "cancelled" })
    expect(app.children.download).toBeUndefined()
    expect(old.view.send.cancel!()).toEqual({ status: "stale" })
    expect(old.can("cancel")).toBe(false)
    app.view.send.open?.()
    expect(states()).toEqual(["idle", "open"])
    expect(old.attempt("start")).toEqual({ status: "stale" })
    const next = app.children.download!.view.send.start!()
    app.stop()
    expect(calls[1]!.signal.aborted).toBe(true)
    expect(await next.tasks.load).toEqual({ status: "stopped" })
    expect(app.view.send.close?.()).toEqual({ status: "stale" })
  })

  it("reports a failure of a region to the actor", async () => {
    const errors: unknown[] = []
    const { app, calls, states } = openVault({ onError: (cause) => errors.push(cause) })
    app.view.send.start?.()
    calls[0]!.reject(Error("offline"))
    await expect.poll(states).toEqual(["idle", "open"])
    expect(errors).toEqual([Error("offline")])
    app.stop()
  })

  it("tells the subscribers and the waits of the region that moved", async () => {
    const { app, calls } = openVault()
    const region = app.children.download!
    const seen: string[] = []
    region.subscribe(({ state }) => seen.push(state))
    app.view.send.shut?.()
    app.view.send.free?.()
    const reached = waitFor(region, "ready")
    const sent = waitFor(region.view.send.start!(), ["ready", "idle"])
    calls[0]!.resolve("file")
    expect(await reached).toEqual({ state: "ready", data: "file" })
    expect(await sent).toEqual({ status: "done", state: "ready", data: "file" })
    expect(seen).toEqual(["busy", "ready"])
    app.stop()
  })

  it("settles a wait on a region like one on a machine: on a pause, a feedback loop and a stop", async () => {
    const job = f.machine("idle", {
      idle: { start: "busy" },
      busy: { tick: f.stay(), end: "done" },
      done: {},
    })
    const other = f.machine("a", { a: { start: "b" }, b: {} })
    const both = f.machine("on", { on: parallel({ job, other }) })
    const observed = () => {
      const app = f.actor(both, { run: "observed", maxSteps: 8 })
      return { app, leave: app.subscribe(() => {}) }
    }

    const paused = observed()
    const pause = waitFor(paused.app.children.job!.view.send.start!(), "done")
    paused.leave()
    expect(await pause).toEqual({ status: "cancelled" })

    const looping = observed()
    const loop = waitFor(looping.app.children.job!.view.send.start!(), "done")
    looping.app.subscribe(() => looping.app.attempt("tick"))
    expect(() => looping.app.attempt("tick")).toThrow("exceeded 8 synchronous steps")
    expect(await loop).toEqual({ status: "cancelled" })

    // The first region hears of the move first, and the second still has to.
    const stopping = observed()
    stopping.app.children.job!.subscribe(() => stopping.app.stop())
    const step = stopping.app.children.other!.view.send.start!()
    expect(step.status).toBe("accepted")
    expect(await waitFor(step, "a")).toEqual({ status: "stopped" })
  })

  it("answers a late send of a region with every task it could have started", async () => {
    const job = f.machine("edit", {
      edit: {
        save: f.task({ done: f.stay(() => {}), fail: "edit" }),
        type: f.stay(),
        leave: "read",
      },
      read: {},
    })
    const app = f.actor(f.machine("on", { on: parallel({ job }) }), {
      children: { job: { tasks: { save: async () => {} } } },
    })
    const { type, leave } = app.children.job!.view.send
    leave!()
    const late = type!()
    expect(late.status).toBe("stale")
    expect(await late.tasks.save).toEqual({ status: "stale" })
    app.stop()
  })

  it("keeps the parent's save running when no region handles the event", async () => {
    const model = f.machine("on", {
      on: parallel({ lock })({ save: f.task({ input: "lock", done: "off", fail: "off" }) }),
      off: {},
    })
    const saved: string[] = []
    const app = f.actor(model, {
      tasks: {
        save: async (region) => {
          saved.push(region.state)
        },
      },
    })
    const step = app.view.send.free!()
    if (step.status !== "ignored") throw Error(step.status)
    const finished = waitFor(step, "off")
    const save = await step.tasks.save
    expectTypeOf(save.status).toEqualTypeOf<"ignored">()
    expect(save).toEqual({ status: "ignored" })
    expect(await finished).toEqual({ status: "ignored" })
    await waitFor(app, "off")
    expect(saved).toEqual(["open"])
    app.stop()
  })

  it("feeds a watch of one region without disturbing the other", () => {
    const signals: AbortSignal[] = []
    let push: (n: number) => void = () => {}
    const feed = f.machine(
      { state: "live", data: 0 },
      {
        live: f.on(f.data<number>, {
          ticks: watch<number>()({ key: () => 0, each: f.stay((_, n) => n) }),
          reset: f.to("live", () => 0),
        }),
      },
    )
    const model = f.machine("on", { on: parallel({ feed, lock }) })
    const app = f.actor(model, {
      children: {
        feed: {
          watch: {
            ticks(_, scope) {
              signals.push(scope.signal)
              push = scope.push
            },
          },
        },
      },
    })
    push(3)
    app.view.send.shut()
    push(4)
    expect(app.get().data).toEqual({
      feed: { state: "live", data: 4 },
      lock: { state: "shut", data: undefined },
    })
    expect(signals).toHaveLength(1)
    app.view.send.reset()
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, false])
    app.stop()
  })

  it("runs region work only while observed, and resumes it", () => {
    const clock = virtualClock()
    const app = f.actor(player, { clock, run: "observed" })
    app.view.send.play()
    expect(clock.pending).toBe(0)
    const leave = app.subscribe(() => {})
    expect(clock.pending).toBe(1)
    leave()
    expect(clock.pending).toBe(0)
    app.subscribe(() => {})
    clock.advance(3000)
    expect(show(app.get())).toBe("playing 0 hidden")
    app.stop()
  })
})

describe("a handle of a region", () => {
  it("keeps its sends through a pause", () => {
    const app = f.actor(player, { clock: virtualClock(), run: "observed" })
    const leave = app.subscribe(() => {})
    const { send } = app.children.playback!.view
    leave()
    app.subscribe(() => {})
    expect(send.play!().status).toBe("accepted")
    expect(app.get().data.playback.state).toBe("playing")
    app.stop()
  })

  it("comes and goes in the view with the state that runs the region", () => {
    const { app } = openVault()
    const shown = () => Object.keys(app.view.children)
    expect(shown()).toEqual(["download", "lock"])
    app.view.send.close?.()
    expect(shown()).toEqual([])
    app.view.send.open?.()
    expect(shown()).toEqual(["download", "lock"])
    app.stop()
  })

  it("stops telling a subscriber that left, even within the same commit", () => {
    const { app } = openVault()
    const region = app.children.lock!
    const seen: string[] = []
    const tell = (name: string) => () => void seen.push(name)
    let leave = () => {}
    region.subscribe(() => leave())
    leave = region.subscribe(tell("second"))
    const done = region.subscribe(tell("third"))
    app.view.send.shut?.()
    done()
    app.view.send.free?.()
    expect(seen).toEqual(["third"])
    app.stop()
  })

  it("tells nobody else once a subscriber stops the actor", () => {
    const { app } = openVault()
    const region = app.children.lock!
    const seen: unknown[] = []
    region.subscribe(() => app.stop())
    region.subscribe((state) => seen.push(state))
    expect(app.attempt("shut").status).toBe("accepted")
    expect(seen).toEqual([])
  })
})

describe("a declared contract", () => {
  it("checks the regions against it", () => {
    const door = f.machine("open", { open: { shut: "shut" }, shut: { lift: "open" } })
    const lamp = f.machine("on", { on: { shut: "off" }, off: {} })
    const house = f.machine<{
      state: { awake: RegionData<{ door: typeof door; lamp: typeof lamp }>; asleep: void }
      event: { shut: void; lift: void; sleep: void }
    }>()({
      initial: { state: "awake", data: { door: { state: "open" }, lamp: { state: "on" } } },
      states: { awake: parallel({ door, lamp })({ sleep: "asleep" }), asleep: {} },
    })
    const app = f.actor(house)
    app.view.send.shut?.()
    expect(app.view.is("awake") && app.view.children.lamp.state).toBe("off")
    app.stop()
  })
})

describe("the parent state", () => {
  const door = f.machine("open", { open: { shut: "shut", slam: "shut" }, shut: { lift: "open" } })
  const lamp = f.machine("on", { on: { shut: "off" }, off: { light: "on" } })

  it("moves on when every region has finished", () => {
    const house = f.machine("awake", {
      awake: parallel({ door, lamp })({
        asleep: when(({ door, lamp }) => door.state === "shut" && lamp.state === "off", "asleep"),
      }),
      asleep: { wake: "awake" },
    })
    const app = f.actor(house)
    app.view.send.slam?.()
    expect(app.get().state).toBe("awake")
    app.view.send.shut?.()
    expect(app.get().state).toBe("asleep")
    app.view.send.wake?.()
    expect(app.get()).toMatchObject({ data: { door: { state: "open" }, lamp: { state: "on" } } })
    app.stop()
  })

  it("starts regions from a seed, and lets a parent route restart one", () => {
    const { calls, load } = jobs()
    const model = f.machine("off", {
      off: { open: f.to("on", () => ({ lock: "shut" as const })) },
      on: parallel({ download, lock })({
        reset: f.stay(({ lock }) => ({ lock, download: { state: "idle" as const } })),
      }),
    })
    const app = f.actor(model, { children: { download: { tasks: { load } } } })
    app.view.send.open?.()
    expect(app.get().data).toEqual({ download: { state: "idle" }, lock: { state: "shut" } })
    app.view.send.free?.()
    app.view.send.start?.()
    const { send } = app.children.lock!.view
    app.view.send.reset?.()
    expect(calls[0]!.signal.aborted).toBe(true)
    expect(app.children.download!.get()).toEqual({ state: "idle" })
    expect(app.get().data).toMatchObject({ lock: { data: { uses: 1 } } })
    expect(send.shut!().status).toBe("accepted")
    app.stop()
  })

  it("starts the work that a region shares between its states over with a new visit", () => {
    const signals: AbortSignal[] = []
    const feed = f.machine("quiet", {
      live: group(
        { quiet: { say: "loud" }, loud: { hush: "quiet" } },
        { poll: f.task({ done: "quiet", fail: "quiet" }) },
      ),
    })
    const app = f.actor(f.machine("on", { on: parallel({ feed })({ again: f.to("on") }) }), {
      children: {
        feed: {
          tasks: {
            poll(_, { signal }) {
              signals.push(signal)
              return new Promise(() => {})
            },
          },
        },
      },
    })
    app.view.send.say?.()
    expect(signals).toHaveLength(1)
    app.view.send.again?.()
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, false])
    app.stop()
  })

  it("restores from a stored state", () => {
    const state = {
      state: "on",
      data: { playback: { state: "playing", data: { at: 7 } }, controls: { state: "visible" } },
    } as const
    const clock = virtualClock()
    const app = f.actor(player, { initial: state, clock })
    clock.advance(3000)
    expect(show(app.get())).toBe("playing 7 hidden")
    app.stop()
  })

  it("runs children beside the regions", () => {
    const chat = f.machine("quiet", { quiet: { say: "loud" }, loud: {} })
    const app = f.actor(
      f.machine("on", {
        on: parallel({ door, lamp })({
          chat: child(chat, { when: ({ door }) => door.state === "open", done: { loud: "off" } }),
        }),
        off: {},
      }),
    )
    const first = app.children.chat!
    app.view.send.light?.()
    expect(app.children.chat).toBe(first)
    app.view.send.shut?.()
    expect(app.children.chat).toBeUndefined()
    app.view.send.lift?.()
    app.children.chat!.view.send.say?.()
    expect(app.get().state).toBe("off")
    expect(app.children.door).toBeUndefined()
    app.stop()
  })

  it("runs inside a child, a group and a nested state, and is restored by history", () => {
    const clock = virtualClock()
    const page = f.machine("open", { open: { clip: child(player) } })
    const app = f.actor(page, { clock })
    let changes = 0
    observe(app).subscribe(() => changes++)
    app.children.clip!.view.send.play()
    expect(changes).toBe(1)
    clock.advance(3000)
    expect(show(app.children.clip!.get())).toBe("playing 0 hidden")
    app.stop()

    const grouped = f.actor(
      f.machine("live", {
        shown: group(
          { live: parallel({ door, lamp })({ rest: "idle" }), idle: { back: "live" } },
          { hide: "gone" },
        ),
        gone: {},
      }),
    )
    grouped.view.send.shut?.()
    expect(grouped.get()).toMatchObject({
      data: { door: { state: "shut" }, lamp: { state: "off" } },
    })
    grouped.view.send.rest?.()
    expect(grouped.children.door).toBeUndefined()
    grouped.view.send.hide?.()
    expect(grouped.get().state).toBe("gone")
    grouped.stop()

    const nested = f.actor(
      f.machine("shown", {
        shown: nest("live", { live: parallel({ door, lamp }) })({ hide: "gone" }),
        gone: { show: history("shown") },
      }),
    )
    nested.view.send.shut?.()
    nested.view.send.hide?.()
    nested.view.send.show?.()
    expect(nested.get()).toMatchObject({
      state: "shown.live",
      data: { door: { state: "shut" }, lamp: { state: "off" } },
    })
    expect(nested.view.send.lift?.().status).toBe("accepted")
    nested.stop()
  })

  it("runs the work of regions inside a child, and stops it with the child", () => {
    const { calls, load } = jobs()
    const page = f.machine("open", { open: { vault: child(vault), leave: "left" }, left: {} })
    const app = f.actor(page, {
      children: { vault: { children: { download: { tasks: { load } } } } },
    })
    app.children.vault!.children.download!.view.send.start!()
    expect(app.view.children.vault?.is("on") && app.view.children.vault.children.lock.data).toEqual(
      {
        uses: 1,
      },
    )
    app.view.send.leave?.()
    expect(calls.map(({ signal }) => signal.aborted)).toEqual([true])
    app.stop()
    // @ts-expect-error The download needs its task at any depth
    expect(() => f.actor(page, { children: { vault: {} } })).toThrow("Missing task")
  })

  it("nests regions, and moves all of them in one commit", async () => {
    const { calls, load } = jobs()
    const inner = f.machine("both", { both: parallel({ download, lock }) })
    const outer = f.machine("on", { on: parallel({ inner, lamp }) })
    const app = f.actor(outer, {
      children: { inner: { children: { download: { tasks: { load } } } } },
    })
    let commits = 0
    app.subscribe(() => commits++)
    const region = app.children.inner!.children.download!
    const { send } = region.view
    app.view.send.light()
    app.view.send.start()
    expect(commits).toBe(1)
    expect(region.get().state).toBe("busy")
    expect(send.start!()).toEqual({ status: "stale" })
    calls[0]!.resolve("file")
    await expect.poll(() => region.get()).toEqual({ state: "ready", data: "file" })
    expect(app.view.children.inner.children.download.state).toBe("ready")
    app.stop()
  })
})

describe("inside a region", () => {
  it("keeps groups, history and automatic rules", () => {
    const clock = virtualClock()
    const deck = f.machine("stopped", {
      stopped: { play: "tape", resume: history("tape") },
      tape: nest("side a", {
        "side a": { flip: "side b", drift: f.after(100, "side b") },
        "side b": { flip: "side a" },
      })({ stop: "stopped", idle: f.after(500, "stopped") }),
    })
    const counter = f.machine(
      { state: "counting", data: { turns: 0 } },
      {
        counting: f.on(f.data<{ turns: number }>, {
          flip: f.stay(({ turns }) => ({ turns: turns + 1 })),
          full: when(
            ({ turns }) => turns === 2,
            f.to("full", () => emit(undefined, "full")),
          ),
        }),
        full: {},
      },
    )
    const seen: string[] = []
    const model = f.machine("on", { on: parallel({ deck, counter }) })
    const app = f.actor(model, { clock, onOutput: (name) => seen.push(name) })
    app.view.send.play()
    clock.advance(100)
    expect(app.get().data.deck.state).toBe("tape.side b")
    app.view.send.flip()
    app.view.send.flip()
    expect(app.get().data.counter.state).toBe("full")
    expect(seen).toEqual(["full"])
    // Moves inside the group left its own timer running.
    clock.advance(400)
    expect(app.get().data.deck.state).toBe("stopped")
    app.view.send.resume()
    expect(app.get().data.deck.state).toBe("tape.side b")
    app.stop()
  })
})

describe("without an actor", () => {
  it("steps both regions as plain data", () => {
    const step = player.next.play()
    if (step.status !== "accepted") throw Error("expected a move")
    expect(step.data).toEqual({
      playback: { state: "playing", data: { at: 0 } },
      controls: { state: "visible" },
    })
    expect(JSON.parse(JSON.stringify(player.step(step, "stall")))).toEqual({
      status: "accepted",
      kind: "stay",
      state: "on",
      data: { playback: { state: "buffering", data: { at: 0 } }, controls: { state: "visible" } },
      outputs: [],
    })
    expect(player.attempt(player.initial, "ready")).toEqual({ status: "ignored" })
    expect(position(player).next.play()).toMatchObject({ status: "accepted" })
  })
})

it("rejects regions it cannot run", () => {
  const door = f.machine("open", { open: { shut: "shut" }, shut: {} })
  const parent = f.machine("a", { a: { door: child(door) } })
  // @ts-expect-error A child belongs to the state that runs the regions
  expect(() => parallel({ parent })).toThrow('children of region "parent"')
  // @ts-expect-error Regions need names
  expect(() => parallel({})).toThrow("named regions")
  // @ts-expect-error The door already handles shut
  expect(() => parallel({ door })({ shut: f.stay() })).toThrow('already handles "shut"')
  expect(() =>
    // @ts-expect-error Both states name a region "door"
    f.machine("a", { a: parallel({ door })({ go: "b" }), b: parallel({ door }) }),
  ).toThrow("Conflicting child door")
  const eager = f.machine("a", {
    a: {
      go: when(
        () => true,
        f.to("b", () => emit(undefined, "x")),
      ),
    },
    b: {},
  })
  expect(() => f.machine("on", { on: parallel({ eager }) })).toThrow("cannot emit")
})

it("does not cancel a wait of a region that starts while its actor pauses", async () => {
  const job = f.machine("idle", { idle: { start: "busy" }, busy: { finish: "done" }, done: {} })
  const model = f.machine("on", { on: parallel({ job })({ listen: watch({}) }) })
  let again = true
  let outcome: Promise<unknown> | undefined
  const app = f.actor(model, {
    run: "observed",
    watch: {
      listen: () => () => {
        if (!again) return
        again = false
        app.subscribe(() => {})
        outcome = waitFor(app.children.job!.view.send.start!(), "done")
      },
    },
  })
  const leave = app.subscribe(() => {})
  leave()
  app.children.job!.attempt("finish")
  expect(await outcome).toEqual({ status: "done", state: "done" })
  app.stop()
})

it("a region follows an automatic rule that replaces it after another region moved", () => {
  const lamp = f.machine("off", { off: { on: "on" }, on: {} })
  const door = f.machine("shut", { shut: { knock: "open" }, open: { slam: "shut" } })
  const app = f.actor(
    f.machine("home", {
      home: parallel({ lamp, door })({
        welcome: when(
          (now) => now.lamp.state === "on" && now.door.state === "shut",
          f.stay((now) => ({ ...now, door: { state: "open" as const } })),
        ),
      }),
    }),
  )
  const { door: shut } = app.view.children
  app.view.send.on()
  expect(app.get().data.door.state).toBe("open")
  expect(app.children.door!.get().state).toBe("open")
  expect(app.view.children.door.state).toBe("open")
  expect(shut.match({ shut: ({ send }) => send.knock().status, open: () => "open" })).toBe("stale")
  app.stop()
})

it("lets go of the earlier snapshots of a region", async () => {
  setFlagsFromString("--expose-gc")
  const collect = runInNewContext("gc") as () => void
  type Note = { text: string }
  const note = f.machine(
    { state: "open", data: { text: "" } },
    { open: f.on(f.data<Note>, { write: f.stay((_, next: Note) => next) }) },
  )
  const app = f.actor(f.machine("page", { page: parallel({ note }) }))
  const first = (() => {
    const draft = { text: "first" }
    app.view.send.write(draft)
    return new WeakRef(draft)
  })()
  // The development history keeps the last 100 to 200 steps.
  for (let turn = 0; turn < 4; turn++) {
    for (let i = 0; i < 100; i++) app.view.send.write({ text: String(i) })
    await new Promise((done) => setTimeout(done))
  }
  collect()
  expect(first.deref()).toBeUndefined()
  expect(app.get().data.note.data.text).toBe("99")
  app.stop()
})
