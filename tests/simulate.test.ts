import { expect, expectTypeOf, test } from "vitest"

import { drafts } from "../examples/auto-save.js"
import { paymentMachine } from "../examples/payment.js"
import { checkout } from "../examples/quote.js"
import { dashboard } from "../examples/scoreboards.js"
import { search } from "../examples/search.js"
import { watch } from "../src/activities.js"
import { child } from "../src/compose.js"
import { actor, after, machine, on, data, stay, task } from "../src/index.js"
import { simulate, explore, virtualClock, replay } from "../src/verify.js"
import { emit, waitFor } from "../src/workflow.js"

test("explore reports a child startup fault on the trace that entered its owner", () => {
  const leaf = machine("active", { active: { feed: watch(() => [NaN], {}) } })
  const model = machine("idle", { idle: { start: "running" }, running: { sub: child(leaf) } })
  const result = explore(model, {
    events: ["start"],
    tasks: {},
    children: { sub: { events: [], tasks: {} } },
    invariants: {},
  })
  expect(result).toMatchObject({
    status: "crashed",
    trace: [{ kind: "send", event: "start" }],
    cause: { message: "Work keys must be strings, finite numbers or bigints" },
  })
})

test("pure edges accept synthetic replies, a scheduled quote can only settle once", () => {
  expect(
    replay(checkout, [
      { type: "quote.fail", data: "offline" },
      { type: "quote.done", data: 0 },
    ]).at(-1)?.step,
  ).toMatchObject({ data: { price: 0 } })
  const desk = simulate(checkout)
  const carrier = desk.job("quote")
  desk.advance(1999)
  expect(carrier.reject("offline")).toBe(true)
  expect(carrier.resolve(0)).toBe(false)
  expect(desk.pending).toHaveLength(0)
  expect(desk.next).toBe(2000)
  desk.advance(1)
  expect(desk.get()).toEqual({ state: "priced", data: { price: 12 } })
  expect(simulate(checkout, desk.trace).steps).toEqual(desk.steps)
  expect(() =>
    simulate(checkout, [
      ...desk.trace,
      { kind: "settle", name: "quote", id: carrier.id, value: 0 },
    ]),
  ).toThrow(/No pending/)
})

test("exploration keeps the spent request distinct and returns a replayable shortest failure", () => {
  const samples = {
    events: ["checkout"],
    tasks: { quote: [{ value: 0 }, { error: "offline" }] },
  } as const
  const report = explore(checkout, {
    ...samples,
    invariants: {
      once: ({ steps }) =>
        steps.filter(({ event }) => event.type === "quote.done" || event.type === "quote.fail")
          .length <= 1,
    },
  })
  expect(report).toMatchObject({ status: "checked" })
  const broken = explore(checkout, {
    ...samples,
    invariants: {
      fallback: ({ steps }) =>
        !(steps[0]?.event.type === "quote.fail" && steps[1]?.event.type === "deadline.after"),
    },
  })
  if (broken.status !== "broken") throw Error("missed fallback")
  expect(broken.trace).toHaveLength(2)
  expect(simulate(checkout, broken.trace).get()).toEqual({ state: "priced", data: { price: 12 } })
  expect(explore(checkout, { ...samples, depth: 0, invariants: {} })).toMatchObject({
    status: "limited",
    reason: "depth",
  })
})

class FreeQuote {
  get value() {
    return 0
  }
}

test.each([
  { sample: "a plain value", answer: { value: 0 } },
  { sample: "an inherited getter", answer: new FreeQuote() },
  { sample: "a name", answer: { name: "success", value: 0 } },
  { sample: "an id", answer: { id: 42, value: 0 } },
  { sample: "a kind", answer: { kind: "stop", value: 0 } },
])("exploration uses the pending quote identity for samples with $sample", ({ answer }) => {
  const report = explore(checkout, {
    events: [],
    tasks: { quote: [answer] },
    invariants: {
      noZero: ({ get }) => {
        const state = get()
        return state.state !== "priced" || state.data.price !== 0
      },
    },
  })
  expect(report).toMatchObject({ status: "broken", invariant: "noZero" })
  if (report.status !== "broken") throw Error("missed the free quote")
  expect(report.trace).toStrictEqual([{ kind: "settle", name: "quote", id: 1, value: 0 }])
  const direct = simulate(checkout)
  direct.job("quote").resolve(answer.value)
  const replayed = simulate(checkout, report.trace)
  expect(replayed.get()).toEqual({ state: "priced", data: { price: 0 } })
  expect(replayed.steps).toEqual(direct.steps)
})

class FailedQuote {
  get error() {
    return "offline"
  }
}

test.each([
  { sample: "inherited error", answer: new FailedQuote() },
  {
    sample: "undefined error",
    answer: { kind: "stop", name: "failure", id: 42, error: undefined },
  },
  {
    sample: "unrelated getter",
    answer: {
      error: "offline",
      get label(): never {
        throw Error("the verifier read sample metadata")
      },
    },
  },
])("exploration replays a rejection with an $sample", ({ answer }) => {
  const report = explore(checkout, {
    events: [],
    tasks: { quote: [answer] },
    invariants: {
      noFailure: ({ steps }) => steps.every(({ event }) => event.type !== "quote.fail"),
    },
  })
  expect(report).toMatchObject({ status: "broken", invariant: "noFailure" })
  if (report.status !== "broken") throw Error("missed the rejection")
  expect(report.trace).toStrictEqual([
    { kind: "settle", name: "quote", id: 1, error: answer.error },
  ])
  const direct = simulate(checkout)
  direct.job("quote").reject(answer.error)
  const replayed = simulate(checkout, report.trace)
  expect(replayed.steps).toStrictEqual(direct.steps)
  expect(replayed.pending).toHaveLength(0)
  expect(replayed.next).toBe(2000)
})

test("same-tag reentry revokes an old request, and only the fresh challenge can redirect", async () => {
  const clock = virtualClock()
  const payments: PromiseWithResolvers<"challenged">[] = []
  const outputs: unknown[] = []
  const real = actor(paymentMachine, {
    clock,
    onOutput: (o) => outputs.push(o),
    tasks: {
      pay: () => {
        const p = Promise.withResolvers<"challenged">()
        payments.push(p)
        return p.promise
      },
      confirm: async () => ({ type: "redirect", url: "/3ds" }),
    },
  })
  const sim = simulate(paymentMachine)
  const pay = ["pay", { invoice: "i" }] as const
  real.attempt(...pay)
  sim.send(...pay)
  const old = sim.job("pay")
  expectTypeOf(old.input).toEqualTypeOf<string>()
  real.attempt("cancel")
  sim.send("cancel")
  real.attempt(...pay)
  sim.send(...pay)
  payments[0]!.resolve("challenged")
  expect(old.resolve("paid")).toBe(false)
  expect(old.signal.aborted).toBe(true)
  payments[1]!.resolve("challenged")
  sim.job("pay").resolve("challenged")
  sim.job("confirm").resolve({ type: "redirect", url: "/3ds" })
  expect(await waitFor(real, "redirecting")).toEqual(sim.get())
  expect(outputs).toEqual(sim.outputs)
  clock.advance(10000)
  sim.advance(10000)
  expect(real.get()).toEqual(sim.get())
  expect(simulate(paymentMachine, sim.trace).outputs).toEqual(outputs)
  real.stop()
})

test("a detached write finishes, a paused successor waits and stop revokes it", () => {
  const sim = simulate(drafts)
  sim.send("edit", { draft: "A" })
  sim.advance(1499)
  sim.send("edit", { draft: "A" })
  sim.advance(1500)
  const a = sim.job("save")
  sim.send("edit", { draft: "B" })
  sim.pause()
  expect(a.resolve()).toBe(true)
  expect(sim.pending).toHaveLength(0)
  sim.resume()
  const b = sim.job("save")
  expect(b.input).toBe("B")
  sim.stop()
  sim.resume()
  expect(b.reject("late")).toBe(false)
  expect(sim.pending).toEqual([])
  expect(simulate(drafts, sim.trace).get()).toEqual({ state: "saving", data: { current: "B" } })
})

test("exploration replays a paused carrier by activation and rejects a settlement from before pause", () => {
  const report = explore(checkout, {
    events: [],
    lifecycle: ["pause", "resume"],
    tasks: { quote: [{ value: 5 }] },
    invariants: {
      "one carrier": ({ pending }) => pending.every((operation) => operation.id === 1),
    },
  })
  if (report.status !== "broken") throw Error("missed the new carrier")
  expect(report.trace).toEqual([{ kind: "pause" }, { kind: "resume" }])
  const resumed = simulate(checkout, report.trace)
  expect(resumed.job("quote").id).toBe(2)
  expect(() =>
    simulate(checkout, [...report.trace, { kind: "settle", name: "quote", id: 1, value: 5 }]),
  ).toThrow(/No pending quote #1/)
  resumed.job("quote").resolve(5)
  expect(simulate(checkout, resumed.trace).get()).toEqual({ state: "priced", data: { price: 5 } })
})

test("equal deadlines follow declaration order and an exit revokes the losing timer", () => {
  const race = machine("open", {
    open: { first: after(10, "won"), second: after(10, "lost") },
    won: {},
    lost: {},
  })
  const clock = virtualClock()
  const real = actor(race, { clock })
  const sim = simulate(race)
  clock.advance(10)
  sim.advance(10)
  expect(sim.steps.map(({ event }) => event.type)).toEqual(["first.after"])
  expect(sim.get()).toEqual({ state: "won" })
  expect(real.get()).toEqual(sim.get())
  expect(clock.pending).toBe(0)
  expect(sim.next).toBeUndefined()
  real.stop()
})

const debounced = machine("idle", {
  idle: { debounce: after(5, "loading") },
  loading: {
    read: task({ done: "ready", fail: "failed" }),
    timeout: after(0, "expired"),
    cancel: "cancelled",
  },
  ready: {},
  failed: {},
  expired: {},
  cancelled: {},
})
const reads = { read: [{ value: undefined }] } as const

test("a read can settle between the debounce and a zero-delay timeout", async () => {
  const tasks = { read: async () => {} }
  const clock = virtualClock()
  const controlled = actor(debounced, { tasks, clock })
  const live = actor(debounced, { tasks })
  try {
    clock.advance(5, () => true)
    expect(controlled.get().state).toBe("loading")
    expect(clock.next).toBe(5)
    expect(await waitFor(controlled, "ready")).toEqual(await waitFor(live, "ready"))
    expect(clock.pending).toBe(0)
  } finally {
    controlled.stop()
    live.stop()
  }

  const result = explore(debounced, {
    events: [],
    tasks: reads,
    invariants: { neverReady: ({ get }) => get().state !== "ready" },
    depth: 2,
    maxSchedules: 3,
  })
  expect(result).toMatchObject({ status: "broken", invariant: "neverReady", now: 5, step: 2 })
  if (result.status !== "broken") throw Error("missed the read")
  expect(result.trace).toStrictEqual([
    { kind: "advance", ms: 5, through: 1 },
    { kind: "settle", name: "read", id: 1, value: undefined },
  ])
  const replayed = simulate(debounced, result.trace)
  expect(replayed.get()).toEqual({ state: "ready" })
  expect(replayed.next).toBeUndefined()
})

test("a public send between deliveries cancels the pending task and timeout", () => {
  const result = explore(debounced, {
    events: ["cancel"],
    tasks: reads,
    invariants: { neverCancelled: ({ get }) => get().state !== "cancelled" },
  })
  if (result.status !== "broken") throw Error("missed cancellation")
  expect(result.trace).toEqual([
    { kind: "advance", ms: 5, through: 1 },
    { kind: "send", event: { type: "cancel" } },
  ])
  const partial = simulate(debounced, result.trace.slice(0, 1))
  const read = partial.job("read")
  partial.send("cancel")
  expect(read.signal.aborted).toBe(true)
  expect(read.resolve()).toBe(false)
  expect(partial.next).toBeUndefined()
  expect(simulate(debounced, result.trace).get()).toEqual({ state: "cancelled" })
})

test("timer alternatives respect both search bounds and keep uninterrupted delivery", () => {
  const samples = { events: [], tasks: reads, invariants: {} }
  expect(explore(debounced, { ...samples, depth: 1 })).toEqual({
    status: "limited",
    reason: "depth",
    schedules: 2,
  })
  expect(explore(debounced, { ...samples, maxSchedules: 2 })).toEqual({
    status: "limited",
    reason: "maxSchedules",
    schedules: 2,
  })
  const result = explore(debounced, {
    ...samples,
    depth: 1,
    maxSchedules: 2,
    invariants: { neverExpired: ({ get }) => get().state !== "expired" },
  })
  if (result.status !== "broken") throw Error("missed the timeout")
  expect(result.trace).toHaveLength(1)
  expect(simulate(debounced, result.trace).steps.map(({ event }) => event.type)).toEqual([
    "debounce.after",
    "timeout.after",
  ])
})

test("a sampled advance can stop at its second delivery and settle before a later timeout", () => {
  const delayed = machine("idle", {
    idle: { debounce: after(2, "waiting") },
    waiting: { begin: after(3, "loading") },
    loading: { read: task({ done: "ready", fail: "failed" }), timeout: after(1, "expired") },
    ready: {},
    failed: {},
    expired: {},
  })
  const result = explore(delayed, {
    events: [],
    tasks: reads,
    advances: [10],
    depth: 2,
    invariants: { neverReady: ({ get }) => get().state !== "ready" },
  })
  if (result.status !== "broken") throw Error("missed the second delivery")
  expect(result.trace).toEqual([
    { kind: "advance", ms: 10, through: 2 },
    { kind: "settle", name: "read", id: 1, value: undefined },
  ])
  const replayed = simulate(delayed, result.trace)
  expect(replayed.now).toBe(5)
  expect(replayed.get()).toEqual({ state: "ready" })
})

test.each([5, 8])(
  "an invariant catches a visible commit before the next deadline at %i ms",
  (second) => {
    const deadlines = machine(
      { state: "busy", data: { bad: false } },
      {
        busy: on(data<{ bad: boolean }>, {
          first: after(
            5,
            stay(() => emit({ bad: true }, { type: "warning" })),
          ),
          second: after(second, "ok"),
        }),
        ok: {},
      },
    )
    const clock = virtualClock()
    const seen: unknown[] = []
    const app = actor(deadlines, { clock, onOutput() {} })
    app.subscribe((s) => seen.push(s))
    clock.advance(10)
    expect(seen).toEqual([{ state: "busy", data: { bad: true } }, { state: "ok" }])
    app.stop()

    const report = explore(deadlines, {
      events: [],
      tasks: {},
      advances: [10],
      depth: 1,
      maxSchedules: 2,
      invariants: {
        safe: ({ get }) => {
          const s = get()
          return s.state !== "busy" || !s.data.bad
        },
      },
    })
    expect(report).toMatchObject({
      status: "broken",
      invariant: "safe",
      schedules: 2,
      step: 1,
      now: 5,
    })
    if (report.status !== "broken") throw Error("missing the transient state")
    expect(report.trace).toHaveLength(1)
    const replayed = simulate(deadlines, report.trace)
    expect(replayed.get()).toEqual(seen[0])
    expect(replayed.outputs).toEqual([{ type: "warning" }])
    expect(replayed.steps.map((step) => step.event.type)).toEqual(["first.after"])
    expect(replayed.now).toBe(5)
    expect(replayed.next).toBe(second)
    replayed.advance(second - 5)
    expect(replayed.get()).toEqual(seen[1])
    expect(simulate(deadlines, replayed.trace).get()).toEqual(seen[1])
  },
)

test("unknown replay commands do not pause active timers", () => {
  const timed = machine("a", { a: { wait: after(5, "b") }, b: {} })
  const sim = simulate(timed, [{ kind: "typo" } as never])
  sim.advance(8)
  expect(sim.get()).toEqual({ state: "b" })
})

test("simulate and replay cover task progress and keyed watches", () => {
  const sim = simulate(search)
  sim.send("search", { query: "lake" })
  sim.job("fetch").push(2)
  expect(sim.get()).toEqual({ state: "loading", data: { query: "lake", received: 2 } })
  sim.job("fetch").resolve(["lake-1"])
  expect(sim.get()).toEqual({ state: "ready", data: { query: "lake", hits: ["lake-1"] } })
  expect(simulate(search, sim.trace).get()).toEqual(sim.get())

  const board = simulate(dashboard)
  board.watch("scores", "A").push(7)
  board.send("show", { games: ["A", "C"] })
  board.watch("scores", "C").push(3)
  expect(board.get().data.scores).toEqual(
    new Map([
      ["A", 7],
      ["C", 3],
    ]),
  )
  expect(simulate(dashboard, board.trace).get()).toEqual(board.get())
})

test("explore searches declared watch streams and replays counterexamples", () => {
  const model = machine(
    { state: "open", data: { total: 0 } },
    {
      open: on(data<{ total: number }>, {
        feed: watch<number>()({
          each: stay(({ total }, delta) => ({ total: total + delta })),
        }),
      }),
    },
  )
  const report = explore(model, {
    events: [],
    tasks: {},
    watch: { feed: [{ value: 1 }, { value: 2 }] },
    depth: 3,
    invariants: { bounded: ({ get }) => get().data.total < 5 },
  })
  expect(report.status).toBe("broken")
  if (report.status !== "broken") throw Error("expected broken")
  expect(simulate(model, report.trace).get().data.total).toBeGreaterThanOrEqual(5)
})

test("explore searches task progress samples and replays counterexamples", () => {
  const model = machine(
    { state: "busy", data: { ticks: 0 } },
    {
      busy: on(data<{ ticks: number }>, {
        work: task(
          { result: data<void>, progress: data<number> },
          {
            each: stay(({ ticks }, n) => ({ ticks: ticks + n })),
            done: "done",
            fail: "done",
          },
        ),
      }),
      done: {},
    },
  )
  const report = explore(model, {
    events: [],
    tasks: { work: [{ value: undefined }] },
    progress: { work: [1] },
    depth: 2,
    invariants: {
      neverTwo: ({ get }) => {
        const s = get()
        return s.state !== "busy" || s.data.ticks < 2
      },
    },
  })
  expect(report.status).toBe("broken")
  if (report.status !== "broken") throw Error("expected broken")
  expect(simulate(model, report.trace).get()).toEqual({ state: "busy", data: { ticks: 2 } })
})

test("explore skips passive watches even when their names are inherited by the samples", () => {
  const panel = machine("open", {
    open: { constructor: watch({}), feed: watch<number>()({ each: "closed" }) },
    closed: {},
  })
  const result = explore(panel, {
    events: [],
    tasks: {},
    watch: { feed: [{ value: 1 }] },
    invariants: { open: ({ get }) => get().state === "open" },
  })
  expect(result).toMatchObject({
    status: "broken",
    trace: [{ kind: "watch", name: "feed", value: 1 }],
  })
})

test("an inherited sample cannot stand in for an interactive watch", () => {
  const panel = machine("open", {
    open: { feed: watch<number>()({ each: "closed" }) },
    closed: {},
  })
  const result = explore(panel, {
    events: [],
    tasks: {},
    watch: Object.create({ feed: [{ value: 1 }] }),
    invariants: {},
  })
  expect(result).toMatchObject({
    status: "crashed",
    trace: [],
    cause: { message: "Missing samples for watch feed" },
  })
})
