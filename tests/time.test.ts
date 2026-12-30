import { expect, test, vi } from "vitest"

import { deadline, debounce, watch } from "../src/activities.js"
import * as f from "../src/index.js"
import { persister, tree } from "../src/persist.js"
import { simulate, virtualClock } from "../src/verify.js"
import type { Clock } from "../src/work.js"
import { record } from "./record.js"

const offer = f.machine("idle", {
  idle: { open: "live" },
  live: f.on(f.data<{ expires: number }>, {
    amend: f.stay((_, fields: { expires: number }) => fields),
    cutoff: deadline(({ expires }) => expires, "closed"),
    cancel: "idle",
  }),
  closed: {},
})
test("absolute cutoff follows a changed timestamp and handles an overdue entry on the next dispatch", () => {
  const sim = simulate(offer)
  sim.advance(20)
  sim.send("open", { expires: 100 })
  expect(sim.next).toBe(100)
  sim.advance(30)
  sim.send("amend", { expires: 120 })
  expect(sim.next).toBe(120)
  sim.send("amend", { expires: 120 })
  sim.advance(69)
  expect(sim.get().state).toBe("live")
  sim.advance(1)
  expect(sim.get().state).toBe("closed")
  expect(simulate(offer, sim.trace).get()).toEqual(sim.get())
  const clock = virtualClock()
  const app = f.actor(offer, { clock })
  clock.advance(10)
  app.attempt("open", { expires: 5 })
  expect(app.get().state).toBe("live")
  clock.advance(0)
  expect(app.get().state).toBe("closed")
  app.stop()
})

test("repeated identical edits reset debounce and private updates retain the latest public due time", () => {
  const m = f.machine("idle", {
    idle: { edit: "writing" },
    writing: f.on(f.data<{ text: string; progress: number }>, {
      edit: f.stay((_, e: { text: string; progress: number }) => e),
      report: f.task(f.data<number>, {
        key: () => 0,
        done: f.stay(({ text }, progress) => ({ text, progress })),
        fail: "idle",
      }),
      flush: debounce(
        100,
        f.to("saved", ({ text, progress }) => ({ text, progress })),
      ),
    }),
    saved: f.data<{ text: string; progress: number }>,
  })
  const sim = simulate(m)
  const edit = { text: "A", progress: 0 }
  sim.send("edit", edit)
  sim.advance(90)
  sim.send("edit", edit)
  sim.advance(90)
  sim.job("report").resolve(75)
  expect(sim.next).toBe(190)
  sim.advance(10)
  expect(sim.get()).toEqual({ state: "saved", data: { text: "A", progress: 75 } })
  expect(simulate(m, sim.trace).get()).toEqual(sim.get())
})

test("a spent deadline stays spent until its timestamp changes", () => {
  const selections: number[] = []
  const m = f.machine(
    { state: "open", data: { due: 5, n: 0 } },
    {
      open: f.on(f.data<{ due: number; n: number }>, {
        tick: deadline(
          ({ due }) => {
            selections.push(due)
            return due
          },
          f.stay(({ due, n }) => ({ due, n: n + 1 })),
        ),
        move: f.stay(({ n }, payload: { due: number }) => ({ due: payload.due, n })),
      }),
    },
  )
  const sim = simulate(m)
  expect(selections).toEqual([5])
  sim.advance(5)
  sim.send("move", { due: 5 })
  expect(sim.next).toBeUndefined()
  sim.send("move", { due: 8 })
  expect(selections).toEqual([5, 5, 5, 8])
  sim.advance(3)
  expect(sim.get().data.n).toBe(2)
})

test("an invalid deadline rejects entry before publishing or replacing the current work", () => {
  const clock = virtualClock()
  const seen: string[] = []
  const starts: AbortSignal[] = []
  const trackedOffer = f.machine("idle", {
    idle: { open: "live" },
    live: f.on(f.data<{ expires: number }>, {
      amend: f.stay((_, { expires }: { expires: number }) => ({ expires })),
      expire: deadline(({ expires }) => expires, "closed"),
      track: watch({}),
    }),
    closed: {},
  })
  const app = f.actor(trackedOffer, {
    clock,
    watch: {
      track: (_, { signal }) => {
        starts.push(signal)
      },
    },
  })
  app.subscribe((state) => seen.push(state.state))
  const idle = app.view.send
  expect(() => idle.open!({ expires: NaN })).toThrow("Invalid deadline")
  expect(app.get()).toEqual({ state: "idle" })
  expect(seen).toEqual([])
  expect(starts).toHaveLength(0)
  idle.open!({ expires: 2.5 })
  expect(clock.next).toBe(2.5)
  expect(() => app.attempt("amend", { expires: -1 })).toThrow("Invalid deadline")
  expect(starts[0]?.aborted).toBe(false)
  clock.advance(2.5)
  expect(seen).toEqual(["live", "closed"])
  expect(starts[0]?.aborted).toBe(true)
  app.stop()
})

test("resuming a live deadline keeps the original timestamp, including when overdue", () => {
  const clock = virtualClock()
  const app = f.actor(offer, { clock, run: "observed" })
  const leave = app.subscribe(() => {})
  app.attempt("open", { expires: 10 })
  leave()
  expect(clock.pending).toBe(0)
  clock.advance(6)
  const pause = app.subscribe(() => {})
  expect(clock.next).toBe(10)
  pause()
  clock.advance(8)
  app.subscribe(() => {})
  expect(clock.next).toBe(14)
  clock.advance(0)
  expect(app.get().state).toBe("closed")
  app.stop()
})

test("a timer reports an invalid destination key and leaves the previous visit usable", () => {
  const clock = virtualClock()
  const errors: unknown[] = []
  const model = f.machine("idle", {
    idle: {
      retry: "live",
      auto: f.after(
        10,
        f.to("live", () => ({ expires: -1 })),
      ),
    },
    live: f.on(f.data<{ expires: number }>, {
      cutoff: deadline(({ expires }) => expires, "closed"),
    }),
    closed: {},
  })
  const app = f.actor(model, { clock, onError: (cause) => errors.push(cause) })
  const idle = app.view.send
  clock.advance(10)
  expect(errors).toEqual([new RangeError("Invalid deadline")])
  expect(app.get().state).toBe("idle")
  idle.retry!({ expires: 15 })
  clock.advance(5)
  expect(app.get().state).toBe("closed")
  app.stop()
})

test("a live debounce starts a full delay when the last subscriber returns", () => {
  const draft = f.machine("editing", {
    editing: { edit: f.stay(() => {}), save: debounce(100, "saved") },
    saved: {},
  })
  const clock = virtualClock()
  const app = f.actor(draft, { clock, run: "observed" })
  const leave = app.subscribe(() => {})
  clock.advance(80)
  app.attempt("edit")
  expect(clock.next).toBe(180)
  leave()
  expect(clock.pending).toBe(0)
  clock.advance(100)
  expect(app.get().state).toBe("editing")
  app.subscribe(() => {})
  expect(clock.next).toBe(280)
  clock.advance(100)
  expect(app.get().state).toBe("saved")
  app.stop()
})

test("repeated timer fires deliver distinct event objects", () => {
  const m = f.machine("a", {
    a: { tick: f.after(10, "b") },
    b: { back: "a" },
  })
  const clock = virtualClock()
  const fires: unknown[] = []
  const app = f.actor(
    record(m, ({ event }) => {
      if (event.type === "tick.after") fires.push(event)
    }),
    {
      clock,
    },
  )
  clock.advance(10)
  app.attempt("back")
  clock.advance(10)
  expect(fires).toHaveLength(2)
  expect(fires[0]).not.toBe(fires[1])
  app.stop()
})

test("a deadline that passes while it is being armed still fires", () => {
  // Every look at this clock takes 10 ms.
  let time = 0
  const fires: (() => void)[] = []
  const clock = {
    get now() {
      return (time += 10)
    },
    schedule(_: number, fire: () => void) {
      fires.push(fire)
      return () => {}
    },
  }
  const model = f.machine("open", { open: { close: deadline(() => 15, "closed") }, closed: {} })
  const onError = vi.fn()
  const app = f.actor(model, { clock, onError })
  for (const fire of fires) fire()
  expect(onError).not.toHaveBeenCalled()
  expect(app.get().state).toBe("closed")
  app.stop()
})

test("leaving a state takes its overdue deadline off the clock", () => {
  const model = f.machine("open", {
    open: { leave: "away", close: deadline(() => 5, "closed") },
    away: {},
    closed: {},
  })
  const clock = virtualClock()
  clock.advance(10)
  const app = f.actor(model, { clock })
  app.attempt("leave")
  expect([clock.pending, clock.next]).toEqual([0, undefined])
  app.stop()
})

test("an overdue deadline waits again when the clock moves back before it fires", () => {
  let now = 100
  const waits: { ms: number; fire: () => void }[] = []
  const clock = {
    get now() {
      return now
    },
    schedule(ms: number, fire: () => void) {
      waits.push({ ms, fire })
      return () => {}
    },
  }
  const model = f.machine("open", { open: { close: deadline(() => 90, "closed") }, closed: {} })
  const app = f.actor(model, { clock })
  now = 50
  waits[0]!.fire()
  expect(app.get().state).toBe("open")
  expect(waits[1]!.ms).toBe(40)
  now = 90
  waits[1]!.fire()
  expect(app.get().state).toBe("closed")
  app.stop()
})

/** Actors that share a clock, each with one timer, and the order in which the timers fire. */
function sharing(clock: Clock, fired: string[]) {
  return (name: string, timer: f.Timer<"off", unknown>) => {
    const model = f.machine("on", { on: { timer }, off: {} })
    const app = f.actor(model, { clock, onError: () => fired.push("error " + name) })
    app.subscribe(() => fired.push(name))
    return app
  }
}

test("a timer without a delay takes its place among the overdue ones, with or without a store", () => {
  const model = f.machine("idle", {
    idle: { go: "armed" },
    armed: { now: f.after(0, "now"), past: deadline(() => 50, "past") },
    now: {},
    past: {},
  })
  for (const stored of [false, true]) {
    const clock = virtualClock()
    clock.advance(100)
    const app = f.actor(model, { clock })
    const storage = { getItem: () => null, setItem: () => {} }
    if (stored) persister(storage, tree(model)).attach(app, "k")
    app.attempt("go")
    clock.advance(0)
    expect(app.get().state).toBe("past")
    app.stop()
  }
  const clock = virtualClock()
  clock.advance(100)
  const fired: string[] = []
  const start = sharing(clock, fired)
  for (const name of ["50", "50 again"]) {
    const timer = deadline(() => 50, "off")
    start(name, timer)
  }
  start("100", f.after(0, "off"))
  const oldest = deadline(() => 20, "off")
  start("20", oldest)
  clock.advance(0)
  expect(fired).toEqual(["20", "50", "50 again", "100"])
})

test("overdue timers keep their order when the clock fails for one of them", () => {
  for (let broken = 1; broken <= 6; broken++) {
    const inner = virtualClock()
    inner.advance(50)
    let calls = 0
    const clock = {
      get now() {
        return inner.now
      },
      schedule(ms: number, fire: () => void) {
        if (++calls === broken) throw new Error("no timer left")
        return inner.schedule(ms, fire)
      },
    }
    const fired: string[] = []
    const start = sharing(clock, fired)
    for (const due of [20, 30, 10])
      start(
        String(due),
        deadline(() => due, "off"),
      )
    inner.advance(0)
    const failed = [20, 30, 10][broken - 1]
    const rest = [10, 20, 30].filter((due) => due !== failed).map(String)
    expect(fired).toEqual([...(failed ? ["error " + failed] : []), ...rest])
    expect(inner.pending).toBe(0)
  }
})

test("a clock that fires at once gets every overdue timer once", () => {
  let calls = 0
  const clock = {
    now: 100,
    schedule(_: number, fire: () => void) {
      calls++
      fire()
      return () => {}
    },
  }
  const stays = f.machine("on", { on: { timer: deadline(() => 50, f.stay()) } })
  f.actor(stays, { clock })
  sharing(clock, [])(
    "10",
    deadline(() => 10, "off"),
  )
  expect(calls).toBe(2)
})

test("a virtual clock refuses a time that it cannot reach, and stays where it was", () => {
  const clock = virtualClock()
  clock.advance(5)
  for (const ms of [-1, NaN, Infinity]) expect(() => clock.advance(ms)).toThrow(RangeError)
  expect(clock.now).toBe(5)
})

test("a virtual clock stops an advance in which timers keep starting each other", () => {
  const clock = virtualClock()
  let fired = 0
  const tick = () => {
    // The clock has to give up first.
    if (fired++ < 20_000) clock.schedule(0, tick)
  }
  tick()
  expect(() => clock.advance(0)).toThrow("Too many timers in one advance")
  expect(clock.now).toBe(0)
})

test("a watch can wait for the next clock turn, or for a time that never comes", () => {
  const clock = virtualClock()
  const m = f.machine("open", {
    open: { feed: watch<"soon" | "never">()({ match: { soon: "closed", never: "lost" } }) },
    closed: {},
    lost: {},
  })
  const app = f.actor(m, {
    clock,
    watch: {
      feed(_, { after }) {
        after(Infinity, "never")
        after(0, "soon")
      },
    },
  })
  expect(clock.pending).toBe(1)
  expect(app.get().state).toBe("open")
  clock.advance(0)
  expect(app.get().state).toBe("closed")
  app.stop()
})
