import { expect, expectTypeOf, test } from "vitest"

import * as compose from "../src/compose.js"
import * as f from "../src/index.js"
import { analyze, verify, simulate, replay } from "../src/verify.js"
import { emit, type OutputOf, when } from "../src/workflow.js"
import { at } from "./record.js"
import { record } from "./record.js"

const model = f.machine("idle", {
  idle: { start: "checking" },
  checking: f.on(f.data<{ amount: number }>, {
    discard: when(({ amount }) => amount < 0, "failed"),
    accept: when(
      ({ amount }) => amount > 0,
      f.to("logging", ({ amount }) => emit({ amount }, { type: "log" })),
    ),
    later: when(() => true, "failed"),
    job: f.task({ done: "ready", fail: "failed" }),
  }),
  logging: f.on(f.data<{ amount: number }>, { finish: when(() => true, "ready") }),
  ready: {},
  failed: {},
})
test("one event settles an ordered chain before observers, work, replay and simulation", () => {
  const event = { type: "start", data: { amount: 3 } } as const
  const step = model.next.start({ amount: 3 })
  expectTypeOf(step.state).toEqualTypeOf<"checking" | "logging" | "ready" | "failed">()
  expect(at(step)).toEqual({ state: "ready" })
  expect(step.outputs).toEqual([{ type: "log" }])
  const seen: string[] = []
  const app = f.actor(model, {
    tasks: {
      job: async () => {
        seen.push("job")
      },
    },
    onOutput: ({ type }) => seen.push(type),
  })
  app.subscribe((s) => seen.push(s.state))
  app.attempt("start", { amount: 3 })
  expect(seen).toEqual(["ready", "log"])
  const sim = simulate(model)
  sim.send("start", { amount: 3 })
  expect(sim.get()).toEqual(at(step))
  expect(sim.pending).toEqual([])
  expect(replay(model, [event])[0]?.step).toEqual(model.step("idle", event))
  expect(verify(model, { events: [event, { type: "start", data: { amount: -1 } }] })).toMatchObject(
    {
      status: "checked",
    },
  )
  expect(model.next.start({ amount: -1 }).state).toBe("failed")
  app.stop()
})
test("a refused automatic rule falls through without publishing a refusal", () => {
  const approval = f.machine("idle", {
    idle: { submit: "review", deny: f.stay(() => f.refuse("denied")) },
    review: {
      first: when(
        () => true,
        f.to("failed", () => f.refuse("unavailable")),
      ),
      fallback: when(
        () => true,
        f.to("ready", () => emit(undefined, { type: "approved" })),
      ),
    },
    ready: {},
    failed: {},
  })
  expectTypeOf<f.ReasonOf<typeof approval>>().toEqualTypeOf<"denied">()
  expectTypeOf<OutputOf<typeof approval>["type"]>().toEqualTypeOf<"approved">()
  expect(approval.attempt("idle", "deny")).toEqual({ status: "refused", reason: "denied" })
  const steps: string[] = []
  const app = f.actor(
    record(approval, ({ step }) => steps.push(step.status)),
    {
      onOutput: ({ type }) => steps.push(type),
    },
  )
  app.attempt("submit")
  expect(app.get().state).toBe("ready")
  expect(steps).toEqual(["accepted", "approved"])
  app.stop()
})

test("initial rules settle before the first read and cycles cannot commit", () => {
  const boot = f.machine("start", { start: { init: when(() => true, "idle") }, idle: {} })
  expect(boot.initial.state).toBe("idle")
  expect(analyze(boot).unreachable).toEqual([])
  expect(verify(boot)).toMatchObject({
    covered: [{ event: "init.when", trace: [] }],
    uncovered: [],
  })
  const cycle = f.machine("idle", {
    idle: { go: "a" },
    a: { again: when(() => true, "b") },
    b: { again: when(() => true, "a") },
  })
  const app = f.actor(cycle)
  expect(() => app.attempt("go")).toThrow(/cycle/)
  expect(app.get()).toEqual({ state: "idle" })
  expect(verify(cycle)).toMatchObject({ status: "crashed" })
})

test("the first activation delivers initial outputs once, before settled work", () => {
  const boot = f.machine("start", {
    start: {
      init: when(
        () => true,
        f.to("ready", () => emit(undefined, { type: "loaded" })),
      ),
    },
    ready: { load: f.task({ done: "done", fail: "done" }) },
    done: {},
  })
  const log: string[] = []
  const app = f.actor(boot, {
    run: "observed",
    onOutput: ({ type }) => log.push(type),
    tasks: {
      load: () => {
        log.push("work")
        return new Promise<void>(() => {})
      },
    },
  })
  expect(app.get()).toEqual({ state: "ready" })
  expect(log).toEqual([])
  const unsubscribe = app.subscribe(() => {})
  unsubscribe()
  app.subscribe(() => {})
  expect(log).toEqual(["loaded", "work", "work"])
  expect(simulate(boot).outputs).toEqual([{ type: "loaded" }])
  app.stop()
})

test("an initial override settles before the first read and delivers its own outputs once", () => {
  const seen: string[] = []
  const app = f.actor(model, {
    run: "observed",
    initial: { state: "checking", data: { amount: 3 } },
    onOutput: ({ type }) => seen.push(type),
    tasks: {
      job: async () => {
        seen.push("job")
      },
    },
  })
  expect(app.get()).toEqual({ state: "ready" })
  expect(seen).toEqual([])
  app.subscribe(() => {})()
  app.subscribe(() => {})
  expect(seen).toEqual(["log"])
  app.stop()
})

test("an automatic return across a group boundary starts a fresh owner", () => {
  const lamp = f.machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })
  const screen = f.machine("open", {
    open: compose.nest("first", { first: { refresh: "reset" } })({
      request: f.task({ done: "done", fail: "done" }),
      panel: compose.child(lamp),
    }),
    reset: { reopen: when(() => true, "open") },
    done: {},
  })
  const sim = simulate(screen)
  const first = sim.job("request")
  sim.children.panel!.send("toggle")
  sim.send("refresh")
  expect(first.signal.aborted).toBe(true)
  expect(sim.job("request").signal.aborted).toBe(false)
  expect(sim.children.panel!.get()).toEqual({ state: "off" })
})

test("an initially completed child delivers its automatic output before replying to the parent", () => {
  const child = f.machine("start", {
    start: {
      init: when(
        () => true,
        f.to("ready", () => emit(undefined, { type: "loaded" })),
      ),
    },
    ready: { load: f.task({ done: "done", fail: "done" }) },
    done: {},
  })
  const parent = f.machine("start", {
    start: { page: compose.child(child, { done: { ready: "done" } }) },
    done: {},
  })
  const log: string[] = []
  const app = f.actor(parent, {
    run: "observed",
    children: {
      page: {
        onOutput: ({ type }) => log.push(type),
        tasks: {
          load: async () => {
            log.push("work")
          },
        },
      },
    },
  })
  app.subscribe((state) => log.push(state.state))
  expect(log).toEqual(["loaded", "done"])
  app.stop()
})

test("stop() during initial output delivery drops the triggering first send", () => {
  const boot = f.machine("start", {
    start: {
      init: when(
        () => true,
        f.to("ready", () => emit(undefined, { type: "loaded" })),
      ),
    },
    ready: { go: "sent" },
    sent: {},
  })
  const app = f.actor(boot, {
    run: "observed",
    onOutput: () => {
      app.stop()
    },
  })
  app.subscribe(() => {})
  expect(app.attempt("go")).toEqual({ status: "stale" })
  expect(app.get()).toEqual({ state: "ready" })
})

test("history metadata does not hide a bare cycle", () => {
  const book = f.machine("open", {
    open: compose.nest("page", { page: { close: "closed" } })(),
    closed: { resume: compose.history("open"), retry: when(() => true, "waiting") },
    waiting: { done: when(() => true, "closed") },
  })
  expect(() => book.next.close()).toThrow(/^Automatic transition cycle$/)
})

test("revisiting a state with symbol data can make progress", () => {
  const remaining = Symbol("remaining")
  const countdown = f.machine(
    { state: "active", data: { [remaining]: 3 } },
    {
      active: f.on(f.data<{ [remaining]: number }>, {
        tick: when(
          (data) => data[remaining] > 0,
          f.stay((data) => ({ [remaining]: data[remaining] - 1 })),
        ),
      }),
    },
  )
  expect(countdown.initial.data[remaining]).toBe(0)
})

test("a state can lose its data and regain them during one automatic chain", () => {
  const model = f.machine(
    { state: "editing", data: { draft: "old" } },
    {
      editing: f.on(f.data<{ draft: string } | undefined>, {
        clear: when(
          (data) => data?.draft === "old",
          f.stay(() => undefined),
        ),
        fill: when(
          (data) => data === undefined,
          f.stay(() => ({ draft: "new" })),
        ),
        finish: when(() => true, "saved"),
      }),
      saved: {},
    },
  )
  expect(model.initial).toEqual({ state: "saved" })
})

test("an intervening visit with data does not erase a bare cycle", () => {
  const model = f.machine("idle", {
    idle: { start: "editing" },
    editing: f.on(f.data<{ draft: string } | undefined>, {
      toggle: when(
        () => true,
        f.stay((data) => (data ? undefined : { draft: "retry" })),
      ),
    }),
  })
  expect(() => model.next.start()).toThrow(/^Automatic transition cycle$/)
})
