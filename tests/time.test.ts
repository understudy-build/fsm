import { expect, test } from "vitest"
import * as f from "../src/index.js"
import { simulate, virtualClock } from "../src/verify.js"

const offer = f.machine("idle", {
  idle: { open: "live" },
  live: f.state<{ expires: number }>().pick(["expires"])({
    amend: f.stay((_, fields: { expires: number }) => fields),
    cutoff: f.deadline(({ expires }) => expires, "closed"),
    cancel: "idle",
  }),
  closed: {},
})
test("absolute cutoff follows a changed timestamp and handles an overdue entry on the next dispatch", () => {
  const sim = simulate(offer)
  sim.advance(20)
  sim.send({ _tag: "open", expires: 100 })
  expect(sim.next).toBe(100)
  sim.advance(30)
  sim.send({ _tag: "amend", expires: 120 })
  expect(sim.next).toBe(120)
  sim.send({ _tag: "amend", expires: 120 })
  sim.advance(69)
  expect(sim.get()._tag).toBe("live")
  sim.advance(1)
  expect(sim.get()._tag).toBe("closed")
  expect(simulate(offer, sim.trace).get()).toEqual(sim.get())
  const clock = virtualClock()
  const app = f.actor(offer, { clock }).start()
  clock.advance(10)
  app.attempt({ _tag: "open", expires: 5 })
  expect(app.get()._tag).toBe("live")
  clock.advance(0)
  expect(app.get()._tag).toBe("closed")
  app.stop()
})

test("repeated identical edits reset debounce and private updates retain the latest public due time", () => {
  const m = f.machine("idle", {
    idle: { edit: "writing" },
    writing: f.state<{ text: string; progress: number }>().pick(["text", "progress"])({
      edit: f.stay((_, e: { text: string; progress: number }) => e),
      report: f.task<number>()({
        done: f.stay(({ text }, progress) => ({ text, progress })),
        fail: "idle",
      }),
      flush: f.debounce(
        100,
        f.to("saved", ({ text, progress }) => ({ text, progress })),
      ),
    }),
    saved: f.state<{ text: string; progress: number }>()({}),
  })
  const sim = simulate(m)
  const edit = { _tag: "edit", text: "A", progress: 0 } as const
  sim.send(edit)
  sim.advance(90)
  sim.send(edit)
  sim.advance(90)
  sim.job("report").resolve(75)
  expect(sim.next).toBe(190)
  sim.advance(10)
  expect(sim.get()).toEqual({ _tag: "saved", text: "A", progress: 75 })
  expect(simulate(m, sim.trace).get()).toEqual(sim.get())
})

test("a spent deadline stays spent until its timestamp changes", () => {
  const selections: number[] = []
  const m = f.machine(
    { _tag: "open", due: 5, n: 0 },
    {
      open: f.state<{ due: number; n: number }>()({
        tick: f.deadline(
          ({ due }) => {
            selections.push(due)
            return due
          },
          f.stay(({ due, n }) => ({ due, n: n + 1 })),
        ),
        move: f.stay(({ n }, event: { due: number }) => ({ due: event.due, n })),
      }),
    },
  )
  const sim = simulate(m)
  expect(selections).toEqual([5])
  sim.advance(5)
  sim.send({ _tag: "move", due: 5 })
  expect(sim.next).toBeUndefined()
  sim.send({ _tag: "move", due: 8 })
  expect(selections).toEqual([5, 5, 5, 8])
  sim.advance(3)
  expect(sim.get().n).toBe(2)
})

test("an invalid deadline rejects entry before publishing or replacing the current work", () => {
  const clock = virtualClock()
  const seen: string[] = []
  const starts: AbortSignal[] = []
  const trackedOffer = f.machine("idle", {
    idle: { open: "live" },
    live: f.state<{ expires: number }>().pick(["expires"])({
      amend: f.stay((_, { expires }: { expires: number }) => ({ expires })),
      expire: f.deadline(({ expires }) => expires, "closed"),
      track: f.watch({}),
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
  app.subscribe((state) => seen.push(state._tag))
  const idle = app.at("idle")!
  expect(() => idle.open({ expires: NaN })).toThrow("Invalid deadline")
  expect(app.get()).toEqual({ _tag: "idle" })
  expect(seen).toEqual([])
  expect(starts).toHaveLength(0)
  idle.open({ expires: 2.5 })
  expect(clock.next).toBe(2.5)
  expect(() => app.attempt({ _tag: "amend", expires: -1 })).toThrow("Invalid deadline")
  expect(starts[0]?.aborted).toBe(false)
  clock.advance(2.5)
  expect(seen).toEqual(["live", "closed"])
  expect(starts[0]?.aborted).toBe(true)
  app.stop()
})

test("resuming a live deadline keeps the original timestamp, including when overdue", () => {
  const clock = virtualClock()
  const app = f.actor(offer, { clock })
  const leave = app.subscribe(() => {})
  app.attempt({ _tag: "open", expires: 10 })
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
  expect(app.get()._tag).toBe("closed")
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
    live: f.state<{ expires: number }>().pick(["expires"])({
      cutoff: f.deadline(({ expires }) => expires, "closed"),
    }),
    closed: {},
  })
  const app = f.actor(model, { clock, onError: (cause) => errors.push(cause) }).start()
  const idle = app.at("idle")!
  clock.advance(10)
  expect(errors).toEqual([new RangeError("Invalid deadline")])
  expect(app.get()._tag).toBe("idle")
  idle.retry({ expires: 15 })
  clock.advance(5)
  expect(app.get()._tag).toBe("closed")
  app.stop()
})

test("a live debounce starts a full delay when the last subscriber returns", () => {
  const draft = f.machine("editing", {
    editing: { edit: f.stay(() => ({})), save: f.debounce(100, "saved") },
    saved: {},
  })
  const clock = virtualClock()
  const app = f.actor(draft, { clock })
  const leave = app.subscribe(() => {})
  clock.advance(80)
  app.attempt("edit")
  expect(clock.next).toBe(180)
  leave()
  expect(clock.pending).toBe(0)
  clock.advance(100)
  expect(app.get()._tag).toBe("editing")
  app.subscribe(() => {})
  expect(clock.next).toBe(280)
  clock.advance(100)
  expect(app.get()._tag).toBe("saved")
  app.stop()
})

test("repeated timer fires deliver distinct event objects", () => {
  const m = f.machine("a", {
    a: { tick: f.after(10, "b") },
    b: { back: "a" },
  })
  const clock = virtualClock()
  const fires: unknown[] = []
  const app = f
    .actor(m, {
      clock,
      onStep: ({ event }) => {
        if (event._tag === "tick.after") fires.push(event)
      },
    })
    .start()
  clock.advance(10)
  app.attempt("back")
  clock.advance(10)
  expect(fires).toHaveLength(2)
  expect(fires[0]).not.toBe(fires[1])
  app.stop()
})
