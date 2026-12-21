import { emit } from "../src/output.js"
import { waitFor } from "../src/wait.js"
import { record } from "./record.js"
import * as v from "valibot"
import { expect, expectTypeOf, test } from "vitest"
import {
  ValidationError,
  actor,
  after,
  machine,
  position,
  refuse,
  schema,
  skip,
  state,
  stay,
  task,
  to,
  watch,
  type EventOf,
  type StateOf,
} from "../src/index.js"
import { virtualClock } from "../src/verify.js"
import { paymentMachine } from "../examples/payment.js"
import { drafts } from "../examples/auto-save.js"
import { paymentMachine as previousPayment } from "../benchmarks/table-payment.js"
import { drafts as previousDrafts } from "../benchmarks/table-auto-save.js"

test("the two authoring forms produce the same graph, effects and decisions", () => {
  function compare(model: typeof paymentMachine | typeof previousPayment) {
    const paid = model.next.pay({ invoice: "i" })
    const pending = paid.next["pay.done"]({ value: "challenged" })
    const redirect = pending.next["confirm.done"]({ value: { _tag: "redirect", url: "/3ds" } })
    return {
      start: model.initial,
      edges: model.edges,
      internal: model.internal,
      state: redirect.state,
      outputs: redirect.outputs,
    }
  }
  expect(compare(paymentMachine)).toEqual(compare(previousPayment))
  expect(drafts.edges).toEqual(previousDrafts.edges)
  const saving = { _tag: "saving", current: "A", queued: "" } as const
  // Each form creates its own key selector.
  const plans = (model: typeof drafts | typeof previousDrafts) =>
    model.plans.map((plan) => ("key" in plan ? { ...plan, key: plan.key?.(saving) } : plan))
  expect(plans(drafts)).toEqual(plans(previousDrafts))
  expect(drafts.step(saving, "save.done")).toEqual(previousDrafts.step(saving, "save.done"))
  expect(drafts.step(saving, { _tag: "save.fail", error: "offline" })).toEqual(
    previousDrafts.step(saving, { _tag: "save.fail", error: "offline" }),
  )
})

test("a schema selects customer fields and a deadline mapper keeps only the id", () => {
  const customer = schema(
    v.object({
      id: v.number(),
      vip: v.optional(v.boolean()),
      contacts: v.array(v.string()),
    }),
  )
  const m = machine("empty", {
    empty: { choose: "selected" },
    selected: customer({
      choose: "selected",
      reset: "empty",
      expiry: after(
        10,
        to("expired", ({ id }) => ({ id })),
      ),
    }),
    expired: state<{ id: number }>()({}),
  })
  const input = { id: 0, vip: false, contacts: ["email"], secret: "should not leak" }
  const selected = m.next.choose(input)
  expect(selected.state).toEqual({ _tag: "selected", id: 0, vip: false, contacts: ["email"] })
  const next = selected.next.choose({ id: 1, contacts: [] })
  expect(next.state).toEqual({ _tag: "selected", id: 1, contacts: [] })
  expect(next.next["expiry.after"]().state).toEqual({ _tag: "expired", id: 1 })
  expectTypeOf(next.state.contacts).toEqualTypeOf<string[]>()
  expectTypeOf<EventOf<typeof m>["_tag"]>().toEqualTypeOf<"choose" | "reset" | "expiry.after">()
  expectTypeOf<StateOf<typeof m>["_tag"]>().toEqualTypeOf<"empty" | "selected" | "expired">()
  // @ts-expect-error a JavaScript caller skipped the required values
  expect(() => m.next.choose({})).toThrow(ValidationError)
})

test("a named task selects its input and carries source fields even when a result has the same keys", async () => {
  const entry = state<{ id: number; secret: string }>()
  const priced = state<{ id: number }>()
  const checkout = machine("idle", {
    idle: { open: "waiting" },
    waiting: entry({
      quote: task<{ _tag: "ok"; id: number }>()({
        input: "id",
        match: { ok: to("approved", ({ id }) => ({ id })) },
        fail: "idle",
      }),
    }),
    approved: priced({
      expiry: after(
        5,
        to("expired", ({ id }) => ({ id })),
      ),
    }),
    expired: priced({}),
  })
  const clock = virtualClock()
  const ids: number[] = []
  const store = actor(checkout, {
    clock,
    tasks: {
      quote: async (id) => {
        expectTypeOf(id).toEqualTypeOf<number>()
        ids.push(id)
        return { _tag: "ok", id: 100 }
      },
    },
  }).start()
  store.at("idle")!.open({ id: 0, secret: "temporary" })
  expect(await waitFor(store, "approved")).toEqual({ _tag: "approved", id: 0 })
  expect(ids).toEqual([0])
  clock.advance(5)
  expect(store.get()).toEqual({ _tag: "expired", id: 0 })
  store.stop()
})

test("reducer annotations define an input and preserve branch-specific domain errors", () => {
  const counter = state<{ n: number }>()
  const m = machine(
    { _tag: "ready", n: 0 },
    {
      ready: counter({
        add: stay(({ n }, { amount }: { amount: number }) =>
          amount < 0 ? refuse("negative") : emit({ n: n + amount }, { _tag: "added", amount }),
        ),
      }),
    },
  )
  const denied = m.next.add({ amount: -1 })
  if (denied._tag !== "refused") throw Error("accepted negative amount")
  expectTypeOf(denied.reason).toEqualTypeOf<"negative">()
  const amounts: number[] = []
  const app = actor(m, { onOutput: ({ amount }) => amounts.push(amount) })
  app.at("ready")!.add({ amount: 5 })
  expect(app.get()).toEqual({ _tag: "ready", n: 5 })
  expect(amounts).toEqual([5])
})

test("ordered choices can fall through to a field-bearing destination", () => {
  const waiting = state<{ id: number }>()
  const m = machine("idle", {
    idle: { start: [to("idle", (_, e: { id: number }) => (e.id < 0 ? {} : skip)), "waiting"] },
    waiting: waiting({}),
  })
  expect(m.next.start({ id: 42 }).state).toEqual({ _tag: "waiting", id: 42 })
  expect(m.next.start({ id: -1 }).state).toEqual({ _tag: "idle" })
})

test("incomplete rows and activities fail when the machine is defined", () => {
  // @ts-expect-error a state still needs its events
  expect(() => machine("idle", { idle: state<{ id: string }>() })).toThrow(/event table for "idle"/)
  // @ts-expect-error a deadline needs a destination
  expect(() => after(10)).toThrow(/delay and a destination/)
  // @ts-expect-error a task needs a failure edge
  expect(() => task({ done: "idle" })).toThrow(/needs fail/)
})

test("a public event can share its name with a task without exposing it on that row", () => {
  const app = actor(paymentMachine, {
    tasks: { pay: async () => "paid", confirm: async () => ({ _tag: "paid" }) },
    onOutput: () => {},
  })
  app.at("idle")!.pay({ invoice: "I" })
  expect(Object.keys(app.at("paying")!)).toEqual(["cancel"])
  expect(app.attempt({ _tag: "pay", invoice: "II" })).toEqual({ _tag: "ignored" })
  // @ts-expect-error JavaScript callers cannot send generated replies
  expect(() => app.attempt({ _tag: "pay.done", value: "paid" })).toThrow(/Internal event/)
})

test("trusted optional fields survive direct entry while a mapper can select a subset", () => {
  type Caption = { caption?: string }
  const m = machine("idle", {
    idle: {
      edit: "draft",
      select: to("draft", (_, { caption }: Caption) => (caption === undefined ? {} : { caption })),
    },
    draft: state<Caption>()({}),
  })
  const input = { caption: "draft", extra: true }
  expect(m.next.edit().state).toEqual({ _tag: "draft" })
  expect(m.next.edit(input).state).toEqual({ _tag: "draft", ...input })
  expect(m.next.select(input).state).toEqual({ _tag: "draft", caption: "draft" })
  const editor = actor(m)
  editor.at("idle")!.edit(input)
  expect(editor.get()).toEqual(m.next.edit(input).state)
})

test("payment and autosave select only checked text and keep empty drafts", () => {
  const submitted = paymentMachine.next.pay({ invoice: "I" })
  const challenge = submitted.next["pay.done"]({ value: "challenged" })
  expect(challenge.state).toEqual({ _tag: "confirming", invoice: "I" })
  const event = { invoice: "I", secret: "discard" }
  expect(paymentMachine.next.pay(event).state).toEqual({ _tag: "paying", invoice: "I" })
  // @ts-expect-error a JavaScript caller skipped the invoice check
  expect(() => paymentMachine.next.pay({ invoice: 1 })).toThrow(ValidationError)
  const app = actor(drafts, { tasks: { save: async () => {} } })
  // @ts-expect-error a JavaScript caller sent an invalid draft
  expect(() => app.at("idle")!.edit({ draft: null })).toThrow(ValidationError)
  expect(app.get()).toEqual({ _tag: "idle" })
  app.at("idle")!.edit({ draft: "" })
  expect(app.get()).toEqual({ _tag: "editing", draft: "" })
})

test("non-plain built-ins and class instances are rejected at compile time and runtime", () => {
  class Boxed {
    value = 1
    read() {
      return this.value
    }
  }
  // @ts-expect-error Date has prototype methods that object spread would erase
  state<Date>()

  const record = machine("idle", {
    idle: {
      load: "loaded",
      mapped: to("loaded", () => new Date() as unknown as { id: string }),
      emitted: to("loaded", () => emit(new Map() as unknown as { id: string }, { _tag: "sent" })),
    },
    loaded: state<{ id: string }>()({ reset: "idle" }),
  })
  // @ts-expect-error non-plain built-in passed dynamically through bound action
  expect(() => record.next.load(new Date())).toThrow(/plain fields/)
  // @ts-expect-error non-plain built-in passed dynamically through step
  expect(() => record.step("idle", Object.assign(new Date(), { _tag: "load" }))).toThrow(/plain fields/)
  expect(() => record.next.mapped()).toThrow(/Invalid decision at idle\.mapped/)
  expect(() => record.next.emitted()).toThrow(/Invalid decision at idle\.emitted/)
  // @ts-expect-error non-plain class instance passed dynamically through bound action
  expect(() => record.next.load(new Boxed())).toThrow(/plain fields/)
  // @ts-expect-error Map cannot be a top-level state record
  state<Map<string, number>>()
  // @ts-expect-error Set cannot be a top-level state record
  state<Set<string>>()
  // @ts-expect-error RegExp cannot be a top-level state record
  state<RegExp>()
  // @ts-expect-error Error cannot be a top-level state record
  state<Error>()
  // @ts-expect-error class instances with prototype methods cannot be state records
  state<Boxed>()

  // Wrapping built-ins as fields of a plain record works cleanly.
  const wrapped = machine("idle", {
    idle: { load: "loaded" },
    loaded: state<{ at: Date; seen: Set<string>; meta: Map<string, number> }>()({
      reset: "idle",
    }),
  })
  const at = new Date(1234)
  const step = wrapped.next.load({ at, seen: new Set(["a"]), meta: new Map([["k", 1]]) })
  expect(step.state.at.getTime()).toBe(1234)
  expect(step.state.seen.has("a")).toBe(true)
  expect(step.state.meta.get("k")).toBe(1)
})

test("reused activity declarations under distinct names run independently and same-name plain reuse throws", async () => {
  const clock = virtualClock()
  const wait = after(10, "done")
  const timed = machine("a", {
    a: { go: "b", x: wait },
    b: { y: wait },
    done: {},
  })
  const app = actor(timed, { clock }).start()
  app.at("a")!.go()
  clock.advance(10)
  expect(app.get()._tag).toBe("done")
  app.stop()

  const load = task({ done: "done", fail: "failed" })
  const loaded = machine("a", {
    a: { first: load },
    b: { second: load },
    done: {},
    failed: {},
  })
  const tApp = actor(loaded, {
    tasks: {
      first: async () => {},
      second: async () => {},
    },
  }).start()
  expect(await waitFor(tApp, "done")).toEqual({ _tag: "done" })
  tApp.stop()

  // Same declaration under the same name in two plain (non-group) rows throws Duplicate activity.
  expect(() =>
    machine("a", {
      // @ts-expect-error duplicate activity name across non-group rows
      a: { x: wait },
      // @ts-expect-error duplicate activity name across non-group rows
      b: { x: wait },
      done: {},
    }),
  ).toThrow(/Duplicate activity/)
})

test("task progress does not inherit match destination type, watch does not leak raw args, and initial fields are exact", () => {
  const matched = machine("busy", {
    busy: {
      work: task<"success", "success">()({
        match: { success: "done" },
        each: "active",
        fail: "failed",
      }),
    },
    active: {},
    done: {},
    failed: {},
  })
  const progressStep = matched.step("busy", { _tag: "work.each", value: "success" })
  expect(progressStep.state._tag).toBe("active")
  expectTypeOf(progressStep.state._tag).toEqualTypeOf<"active">()

  // A watch update is not a task result.
  const watched = machine("a", {
    a: {
      feed: watch<number>()({ each: "b" }),
    },
    b: state<{ note?: string }>()({}),
  })
  expect(watched.step("a", { _tag: "feed.each", value: 42 }).state).toEqual({ _tag: "b" })

  // Mixed-arm initial states and explicit extra undefined keys are rejected.
  type Split =
    | { readonly _tag: "open"; readonly mode: "one"; readonly a: number }
    | { readonly _tag: "open"; readonly mode: "two"; readonly b: number }
  const mixedInit = { _tag: "open" as const, mode: "one" as const, a: 1, b: 2 }
  machine<{ state: Split; event: { _tag: "noop" } }>()({
    // @ts-expect-error mixed-arm field b does not belong on mode "one"
    initial: mixedInit,
    states: {
      open: {
        noop: stay((s) =>
          s.mode === "one" ? { mode: "one" as const, a: s.a } : { mode: "two" as const, b: s.b },
        ),
      },
    },
  })
  const extraUndef = { _tag: "open" as const, mode: "one" as const, a: 1, extra: undefined }
  machine<{ state: Split; event: { _tag: "noop" } }>()({
    // @ts-expect-error explicit extra undefined property is rejected
    initial: extraUndef,
    states: {
      open: {
        noop: stay((s) =>
          s.mode === "one" ? { mode: "one" as const, a: s.a } : { mode: "two" as const, b: s.b },
        ),
      },
    },
  })

  // Bound actions preserve plain-object event payloads on bare routes and reject non-plain arguments.
  const explicitEvents: unknown[] = []
  const explicitPayload = machine<{
    state: { readonly _tag: "off" } | { readonly _tag: "on" }
    event: { readonly _tag: "toggle"; readonly source: string }
  }>()({
    initial: "off",
    states: { off: { toggle: "on" }, on: { toggle: "off" } },
  })
  const epApp = actor(
    record(explicitPayload, ({ event }) => explicitEvents.push(event)),
    {},
  )
  epApp.at("off")!.toggle({ source: "keyboard" })
  expect(explicitEvents).toEqual([{ _tag: "toggle", source: "keyboard" }])
  epApp.stop()

  const sharedEvents: unknown[] = []
  const sharedPayload = machine("a", {
    a: { go: "z" },
    c: { go: to("z", (_, e: { n: number }) => ({ _unused: e.n && undefined }) as never) },
    z: {},
  })
  const spApp = actor(
    record(sharedPayload, ({ event }) => sharedEvents.push(event)),
    {},
  )
  spApp.at("a")!.go({ n: 5 })
  expect(sharedEvents).toEqual([{ _tag: "go", n: 5 }])
  spApp.stop()

  const door = machine("closed", { closed: { open: "opened" }, opened: { close: "closed" } })
  const dApp = actor(door)
  const openHandler = dApp.at("closed")!.open as (event?: unknown) => unknown
  expect(() => openHandler(new Event("click"))).toThrow("Expected plain fields")
  dApp.stop()

  // Union initial states reject excess fields on any arm; mapped decisions reject required undefined extras.
  const unionInitial = { _tag: "a", secret: "leak" } as
    | { readonly _tag: "a"; readonly secret: string }
    | { readonly _tag: "b" }
  machine(
    // @ts-expect-error union initial state carries unexpected field on one arm
    unionInitial,
    { a: { next: "b" }, b: {} },
  )
  const mixedStringInitial = "a" as "a" | { readonly _tag: "b"; readonly secret: string }
  machine(
    // @ts-expect-error string | object union initial state still checks excess fields
    mixedStringInitial,
    { a: { next: "b" }, b: {} },
  )
  machine("a", {
    a: {
      // @ts-expect-error required extra property typed undefined is rejected
      go: to("b", () => ({ x: 1, extra: undefined as undefined })),
    },
    b: state<{ x: number }>()({}),
  })

  // InvalidFields catches methods alongside unknown and Error subclasses with any properties.
  class WithUnknownAndMethod {
    data: unknown
    read() {
      return 1
    }
  }
  // @ts-expect-error class method must not hide behind an unknown property
  state<WithUnknownAndMethod>()
  interface CustomAnyError extends Error {
    data: ReturnType<typeof JSON.parse>
  }
  // @ts-expect-error Error subclass with any property is still rejected
  state<CustomAnyError>()
})

test("trusted fields cannot disappear through bound actions or tagged dispatch", () => {
  const model = machine("idle", {
    idle: { load: "loaded" },
    loaded: state<{ id: string }>()({}),
  })
  const fields = Object.defineProperty({ id: "x" }, "id", { enumerable: false })
  const event = Object.defineProperty({ _tag: "load" as const, id: "x" }, "id", { enumerable: false })
  const app = actor(model)
  for (const send of [
    () => model.next.load(fields),
    () => model.step("idle", event),
    () => position(model).next.load(fields),
    () => app.at("idle")!.load(fields),
    () => app.attempt(event),
  ])
    expect(send).toThrow(/enumerable/)
  expect(app.get()).toEqual({ _tag: "idle" })
  app.at("idle")!.load({ id: "x" })
  expect(app.get()).toEqual({ _tag: "loaded", id: "x" })
})
