import { emit, type OutputOf } from "../src/output.js"
import { record } from "./record.js"
import { expect, expectTypeOf, test } from "vitest"
import * as f from "../src/index.js"
import { analyze, verify, simulate, replay } from "../src/verify.js"

const model = f.machine("idle", {
  idle: { start: "checking" },
  checking: f.state<{ amount: number }>()({
    discard: f.when(({ amount }) => amount < 0, "failed"),
    accept: f.when(
      ({ amount }) => amount > 0,
      f.to("logging", ({ amount }) => emit({ amount }, { _tag: "log" })),
    ),
    later: f.when(() => true, "failed"),
    job: f.task({ done: "ready", fail: "failed" }),
  }),
  logging: f.state<{ amount: number }>()({ finish: f.when(() => true, "ready") }),
  ready: {},
  failed: {},
})
test("one event settles an ordered chain before observers, work, replay and simulation", () => {
  const event = { _tag: "start", amount: 3 } as const
  const step = model.next.start({ amount: 3 })
  expectTypeOf(step.state._tag).toEqualTypeOf<"checking" | "logging" | "ready" | "failed">()
  expect(step.state).toEqual({ _tag: "ready" })
  expect(step.outputs).toEqual([{ _tag: "log" }])
  const seen: string[] = []
  const app = f.actor(model, {
    tasks: {
      job: async () => {
        seen.push("job")
      },
    },
    onOutput: ({ _tag }) => seen.push(_tag),
  })
  app.subscribe((s) => seen.push(s._tag))
  app.attempt(event)
  expect(seen).toEqual(["ready", "log"])
  const sim = simulate(model)
  sim.send(event)
  expect(sim.get()).toEqual(step.state)
  expect(sim.pending).toEqual([])
  expect(replay(model, [event])[0]?.step).toEqual(model.step("idle", event))
  expect(verify(model, { events: [event, { ...event, amount: -1 }] })).toMatchObject({
    _tag: "checked",
  })
  expect(model.next.start({ amount: -1 }).state._tag).toBe("failed")
  app.stop()
})
test("a refused automatic rule falls through without publishing a refusal", () => {
  const approval = f.machine("idle", {
    idle: { submit: "review", deny: f.stay(() => f.refuse("denied")) },
    review: {
      first: f.when(
        () => true,
        f.to("failed", () => f.refuse("unavailable")),
      ),
      fallback: f.when(
        () => true,
        f.to("ready", () => emit({}, { _tag: "approved" })),
      ),
    },
    ready: {},
    failed: {},
  })
  expectTypeOf<f.ReasonOf<typeof approval>>().toEqualTypeOf<"denied">()
  expectTypeOf<OutputOf<typeof approval>["_tag"]>().toEqualTypeOf<"approved">()
  expect(approval.attempt("idle", "deny")).toEqual({ _tag: "refused", reason: "denied" })
  const steps: string[] = []
  const app = f.actor(
    record(approval, ({ step }) => steps.push(step._tag)),
    {
      onOutput: ({ _tag }) => steps.push(_tag),
    },
  )
  app.attempt("submit")
  expect(app.get()._tag).toBe("ready")
  expect(steps).toEqual(["accepted", "approved"])
  app.stop()
})

test("initial rules settle before the first read and cycles cannot commit", () => {
  const boot = f.machine("start", { start: { init: f.when(() => true, "idle") }, idle: {} })
  expect(boot.initial._tag).toBe("idle")
  expect(analyze(boot).unreachable).toEqual([])
  expect(verify(boot)).toMatchObject({ covered: [{ event: "init.when", trace: [] }], uncovered: [] })
  const cycle = f.machine("idle", {
    idle: { go: "a" },
    a: { again: f.when(() => true, "b") },
    b: { again: f.when(() => true, "a") },
  })
  const app = f.actor(cycle)
  expect(() => app.attempt("go")).toThrow(/cycle/)
  expect(app.get()).toEqual({ _tag: "idle" })
  expect(verify(cycle)).toMatchObject({ _tag: "crashed" })
})

test("the first activation delivers initial outputs once, before settled work", () => {
  const boot = f.machine("start", {
    start: {
      init: f.when(
        () => true,
        f.to("ready", () => emit({}, { _tag: "loaded" })),
      ),
    },
    ready: { load: f.task({ done: "done", fail: "done" }) },
    done: {},
  })
  const log: string[] = []
  const app = f.actor(boot, {
    onOutput: ({ _tag }) => log.push(_tag),
    tasks: {
      load: () => {
        log.push("work")
        return new Promise<void>(() => {})
      },
    },
  })
  expect(app.get()).toEqual({ _tag: "ready" })
  expect(log).toEqual([])
  const unsubscribe = app.subscribe(() => {})
  unsubscribe()
  app.start()
  expect(log).toEqual(["loaded", "work", "work"])
  expect(simulate(boot).outputs).toEqual([{ _tag: "loaded" }])
  app.stop()
})

test("an initial override settles before the first read and delivers its own outputs once", () => {
  const seen: string[] = []
  const app = f.actor(model, {
    initial: { _tag: "checking", amount: 3 },
    onOutput: ({ _tag }) => seen.push(_tag),
    tasks: {
      job: async () => {
        seen.push("job")
      },
    },
  })
  expect(app.get()).toEqual({ _tag: "ready" })
  expect(seen).toEqual([])
  app.start()
  app.stop()
  app.start()
  expect(seen).toEqual(["log"])
  app.stop()
})

test("an automatic return across a group boundary starts a fresh owner", () => {
  const lamp = f.machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })
  const screen = f.machine("open", {
    open: f.nest("first", { first: { refresh: "reset" } })({
      request: f.task({ done: "done", fail: "done" }),
      panel: f.child(lamp),
    }),
    reset: { reopen: f.when(() => true, "open") },
    done: {},
  })
  const sim = simulate(screen)
  const first = sim.job("request")
  sim.children.panel!.send("toggle")
  sim.send("refresh")
  expect(first.signal.aborted).toBe(true)
  expect(sim.job("request").signal.aborted).toBe(false)
  expect(sim.children.panel!.get()).toEqual({ _tag: "off" })
})

test("an initially completed child delivers its automatic output before replying to the parent", () => {
  const child = f.machine("start", {
    start: {
      init: f.when(
        () => true,
        f.to("ready", () => emit({}, { _tag: "loaded" })),
      ),
    },
    ready: { load: f.task({ done: "done", fail: "done" }) },
    done: {},
  })
  const parent = f.machine("start", {
    start: { page: f.child(child, { done: { ready: "done" } }) },
    done: {},
  })
  const log: string[] = []
  const app = f.actor(parent, {
    children: {
      page: {
        onOutput: ({ _tag }) => log.push(_tag),
        tasks: {
          load: async () => {
            log.push("work")
          },
        },
      },
    },
  })
  app.subscribe((state) => log.push(state._tag))
  expect(log).toEqual(["loaded", "done"])
  app.stop()
})

test("stop() during initial output delivery drops the triggering first send", () => {
  const boot = f.machine("start", {
    start: {
      init: f.when(
        () => true,
        f.to("ready", () => emit({}, { _tag: "loaded" })),
      ),
    },
    ready: { go: "sent" },
    sent: {},
  })
  const app = f.actor(boot, {
    onOutput: () => {
      app.stop()
    },
  })
  expect(app.attempt("go")).toEqual({ _tag: "queued" })
  expect(app.get()).toEqual({ _tag: "ready" })
})

test("history metadata does not hide a bare cycle", () => {
  const book = f.machine("open", {
    open: f.nest("page", { page: { close: "closed" } })(),
    closed: { resume: f.history("open"), retry: f.when(() => true, "waiting") },
    waiting: { done: f.when(() => true, "closed") },
  })
  expect(() => book.next.close()).toThrow(/^Automatic transition cycle$/)
})

test("a user field named _history still counts as data for automatic transitions", () => {
  const countdown = f.machine(
    { _tag: "idle", _history: 3 },
    {
      idle: f.state<{ _history: number }>()({
        tick: f.when(
          ({ _history }) => _history > 0,
          f.stay(({ _history }) => ({ _history: _history - 1 })),
        ),
      }),
    },
  )
  expect(countdown.initial._history).toBe(0)
})

test("revisiting a tag with symbol data can make progress", () => {
  const remaining = Symbol("remaining")
  const countdown = f.machine(
    { _tag: "active", [remaining]: 3 },
    {
      active: f.state<{ [remaining]: number }>()({
        tick: f.when(
          (state) => state[remaining] > 0,
          f.stay((state) => ({ [remaining]: state[remaining] - 1 })),
        ),
      }),
    },
  )
  expect(countdown.initial[remaining]).toBe(0)
})

test("a tag can lose its fields and regain them during one automatic chain", () => {
  const model = f.machine(
    { _tag: "editing", draft: "old" },
    {
      editing: f.state<{ draft?: string }>()({
        clear: f.when(
          ({ draft }) => draft === "old",
          f.stay(() => ({})),
        ),
        fill: f.when(
          ({ draft }) => draft === undefined,
          f.stay(() => ({ draft: "new" })),
        ),
        finish: f.when(() => true, "saved"),
      }),
      saved: {},
    },
  )
  expect(model.initial).toEqual({ _tag: "saved" })
})

test("an intervening visit with data does not erase a bare cycle", () => {
  const model = f.machine("idle", {
    idle: { start: "editing" },
    editing: f.state<{ draft?: string }>()({
      toggle: f.when(
        () => true,
        f.stay(({ draft }) => (draft === undefined ? { draft: "retry" } : {})),
      ),
    }),
  })
  expect(() => model.next.start()).toThrow(/^Automatic transition cycle$/)
})
