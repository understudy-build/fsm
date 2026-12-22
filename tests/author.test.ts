import { at } from "./record.js"
import { record } from "./record.js"
import * as v from "valibot"
import { expect, expectTypeOf, test } from "vitest"
import {
  ValidationError,
  actor,
  after,
  machine,
  refuse,
  schema,
  skip,
  state,
  stay,
  task,
  to,
  type EventOf,
  type StateOf,
} from "../src/index.js"
import { watch } from "../src/activities.js"
import { group, nest } from "../src/compose.js"
import { emit, waitFor } from "../src/workflow.js"
import { virtualClock } from "../src/verify.js"
import { paymentMachine } from "../examples/payment.js"
import { drafts } from "../examples/auto-save.js"
import { paymentMachine as previousPayment } from "../benchmarks/table-payment.js"
import { drafts as previousDrafts } from "../benchmarks/table-auto-save.js"

test("the two authoring forms produce the same graph, effects and decisions", () => {
  function compare(model: typeof paymentMachine | typeof previousPayment) {
    const paid = model.next.pay({ invoice: "i" })
    const pending = paid.next["pay.done"]("challenged")
    const redirect = pending.next["confirm.done"]({ type: "redirect", url: "/3ds" })
    return {
      start: model.initial,
      edges: model.edges,
      internal: model.internal,
      state: at(redirect),
      outputs: redirect.outputs,
    }
  }
  expect(compare(paymentMachine)).toEqual(compare(previousPayment))
  expect(drafts.edges).toEqual(previousDrafts.edges)
  const saving = { state: "saving", data: { current: "A", queued: "" } } as const
  // Each form creates its own key selector.
  const plans = (model: typeof drafts | typeof previousDrafts) =>
    model.plans.map((plan) => ("key" in plan ? { ...plan, key: plan.key?.(saving.data) } : plan))
  expect(plans(drafts)).toEqual(plans(previousDrafts))
  expect(drafts.step(saving, "save.done")).toEqual(previousDrafts.step(saving, "save.done"))
  expect(drafts.step(saving, { type: "save.fail", data: "offline" })).toEqual(
    previousDrafts.step(saving, { type: "save.fail", data: "offline" }),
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
      choose: to("selected"),
      reset: "empty",
      expiry: after(
        10,
        to("expired", ({ id }) => ({ id })),
      ),
    }),
    expired: state<{ id: number }>(),
  })
  const input = { id: 0, vip: false, contacts: ["email"], secret: "should not leak" }
  const selected = m.next.choose(input)
  expect(at(selected)).toEqual({ state: "selected", data: { id: 0, vip: false, contacts: ["email"] } })
  const next = selected.next.choose({ id: 1, contacts: [] })
  expect(at(next)).toEqual({ state: "selected", data: { id: 1, contacts: [] } })
  expect(at(next.next["expiry.after"]())).toEqual({ state: "expired", data: { id: 1 } })
  expectTypeOf(next.data.contacts).toEqualTypeOf<string[]>()
  expectTypeOf<EventOf<typeof m>["type"]>().toEqualTypeOf<"choose" | "reset" | "expiry.after">()
  expectTypeOf<StateOf<typeof m>["state"]>().toEqualTypeOf<"empty" | "selected" | "expired">()
  // @ts-expect-error a JavaScript caller skipped the required values
  expect(() => m.next.choose({})).toThrow(ValidationError)
})

test("a named task selects its input and carries source fields even when a result has the same keys", async () => {
  const entry = state<{ id: number; secret: string }>()
  const priced = state<{ id: number }>()
  const checkout = machine("idle", {
    idle: { open: "waiting" },
    waiting: entry({
      quote: task<{ type: "ok"; id: number }>()({
        input: "id",
        by: "type",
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
    expired: priced,
  })
  const clock = virtualClock()
  const ids: number[] = []
  const store = actor(checkout, {
    clock,
    tasks: {
      quote: async (id) => {
        expectTypeOf(id).toEqualTypeOf<number>()
        ids.push(id)
        return { type: "ok", id: 100 }
      },
    },
  })
  store.view.send.open!({ id: 0, secret: "temporary" })
  expect(await waitFor(store, "approved")).toEqual({ state: "approved", data: { id: 0 } })
  expect(ids).toEqual([0])
  clock.advance(5)
  expect(store.get()).toEqual({ state: "expired", data: { id: 0 } })
  store.stop()
})

test("reducer annotations define an input and preserve branch-specific domain errors", () => {
  const counter = state<{ n: number }>()
  const m = machine(
    { state: "ready", data: { n: 0 } },
    {
      ready: counter({
        add: stay(({ n }, { amount }: { amount: number }) =>
          amount < 0 ? refuse("negative") : emit({ n: n + amount }, { type: "added", amount }),
        ),
      }),
    },
  )
  const denied = m.next.add({ amount: -1 })
  if (denied.status !== "refused") throw Error("accepted negative amount")
  expectTypeOf(denied.reason).toEqualTypeOf<"negative">()
  const amounts: number[] = []
  const app = actor(m, { onOutput: ({ amount }) => amounts.push(amount) })
  app.view.send.add!({ amount: 5 })
  expect(app.get()).toEqual({ state: "ready", data: { n: 5 } })
  expect(amounts).toEqual([5])
})

test("ordered choices can fall through to a field-bearing destination", () => {
  const waiting = state<{ id: number }>()
  const m = machine("idle", {
    idle: { start: [to("idle", (_, e: { id: number }) => (e.id < 0 ? undefined : skip)), "waiting"] },
    waiting,
  })
  expect(at(m.next.start({ id: 42 }))).toEqual({ state: "waiting", data: { id: 42 } })
  expect(at(m.next.start({ id: -1 }))).toEqual({ state: "idle" })
})

test("a state that only declares its data is final and still takes the work its group shares", () => {
  const read = { read: "page" } as const
  const page = state<{ title: string }>()
  const input = { title: "Pier" }
  const plain = machine("idle", { idle: read, page })
  expect(at(plain.next.read(input))).toEqual({ state: "page", data: input })
  expect(plain.attempt({ state: "page", data: input }, { type: "read", data: input }).status).toBe(
    "ignored",
  )
  const parsed = schema(v.object({ title: v.pipe(v.string(), v.trim()) }))
  const trimmed = machine("idle", { idle: read, page: parsed })
  expect(at(trimmed.next.read({ title: " Pier " }))).toEqual({ state: "page", data: input })
  expect(() => trimmed.next.read({ title: 1 } as never)).toThrow(ValidationError)

  const flat = machine("idle", { idle: read, open: group({ page }, { close: "idle" }) })
  expect(at(flat.next.read(input).next.close())).toEqual({ state: "idle" })
  const nested = machine("idle", {
    idle: { read: "open" },
    open: nest("page", { page })({ close: "idle" }),
  })
  expect(at(nested.next.read(input))).toEqual({ state: "open.page", data: input })
  expect(at(nested.next.read(input).next.close())).toEqual({ state: "idle" })
  type Contract = { state: { idle: void; page: { title: string } }; event: { read: { title: string } } }
  const declared = machine<Contract>()({ initial: "idle", states: { idle: read, page } })
  expect(at(declared.next.read(input))).toEqual({ state: "page", data: input })
  // @ts-expect-error the contract stores a title, not an id
  machine<Contract>()({ initial: "idle", states: { idle: read, page: state<{ id: string }>() } })
})

test("incomplete rows and activities fail when the machine is defined", () => {
  // @ts-expect-error a row needs the data that state() declares, not the function itself
  expect(() => machine("idle", { idle: state })).toThrow(/event table for "idle"/)
  // @ts-expect-error a deadline needs a destination
  expect(() => after(10)).toThrow(/delay and a destination/)
  // @ts-expect-error a task needs a failure edge
  expect(() => task({ done: "idle" })).toThrow(/needs fail/)
})

test("a public event can share its name with a task without exposing it on that row", () => {
  const app = actor(paymentMachine, {
    tasks: { pay: async () => "paid", confirm: async () => ({ type: "paid" }) },
    onOutput: () => {},
  })
  app.view.send.pay!({ invoice: "I" })
  expect(Object.keys(app.view.send)).toEqual(["cancel"])
  expect(app.attempt("pay", { invoice: "II" })).toEqual({ status: "ignored" })
  // @ts-expect-error JavaScript callers cannot send generated replies
  expect(() => app.attempt("pay.done", { value: "paid" })).toThrow(/Internal event/)
})

test("optional fields survive direct entry while a mapper selects the fields of a wider payload", () => {
  type Caption = { caption?: string }
  const m = machine("idle", {
    idle: {
      edit: "draft",
      select: to("draft", (_, { caption }: Caption) => (caption === undefined ? {} : { caption })),
    },
    draft: state<Caption>(),
  })
  const input = { caption: "draft", extra: true }
  const draft = { state: "draft", data: { caption: "draft" } }
  expect(at(m.next.edit({}))).toEqual({ state: "draft", data: {} })
  expect(at(m.next.select(input))).toEqual(draft)
  // @ts-expect-error the draft would keep the extra field
  m.next.edit(input)
  const { caption } = input
  const editor = actor(m)
  editor.view.send.edit!({ caption })
  expect(editor.get()).toEqual(draft)
})

test("payment and autosave select only checked text and keep empty drafts", () => {
  const submitted = paymentMachine.next.pay({ invoice: "I" })
  const challenge = submitted.next["pay.done"]("challenged")
  expect(at(challenge)).toEqual({ state: "confirming", data: { invoice: "I" } })
  const event = { invoice: "I", secret: "discard" }
  expect(at(paymentMachine.next.pay(event))).toEqual({ state: "paying", data: { invoice: "I" } })
  // @ts-expect-error a JavaScript caller skipped the invoice check
  expect(() => paymentMachine.next.pay({ invoice: 1 })).toThrow(ValidationError)
  const app = actor(drafts, { tasks: { save: async () => {} } })
  // @ts-expect-error a JavaScript caller sent an invalid draft
  expect(() => app.view.send.edit!({ draft: null })).toThrow(ValidationError)
  expect(app.get()).toEqual({ state: "idle" })
  app.view.send.edit!({ draft: "" })
  expect(app.get()).toEqual({ state: "editing", data: { draft: "" } })
})

test("reused activity declarations under distinct names run independently and same-name plain reuse throws", async () => {
  const clock = virtualClock()
  const wait = after(10, "done")
  const timed = machine("a", {
    a: { go: "b", x: wait },
    b: { y: wait },
    done: {},
  })
  const app = actor(timed, { clock })
  app.view.send.go!()
  clock.advance(10)
  expect(app.get().state).toBe("done")
  app.stop()

  const load = task({ done: "done", fail: "failed" })
  const loaded = machine("a", {
    a: { first: load },
    b: { second: load },
    done: { again: "b" },
    failed: {},
  })
  const tApp = actor(loaded, {
    tasks: {
      first: async () => {},
      second: async () => {},
    },
  })
  expect(await waitFor(tApp, "done")).toEqual({ state: "done" })
  tApp.stop()

  // Same declaration under the same name in two plain (non-group) rows throws Duplicate activity.
  expect(() =>
    machine("a", {
      // @ts-expect-error duplicate activity name across non-group rows
      a: { x: wait, go: "b" },
      // @ts-expect-error duplicate activity name across non-group rows
      b: { x: wait },
      done: {},
    }),
  ).toThrow(/Duplicate activity/)
})

test("task progress does not inherit match destination type, watch does not leak raw args, and starting data is checked", () => {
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
  const progressStep = matched.step("busy", { type: "work.each", data: "success" })
  expect(progressStep.state).toBe("active")
  expectTypeOf(progressStep.state).toEqualTypeOf<"active">()

  // A watch update is not a task result.
  const watched = machine("a", {
    a: {
      feed: watch<number>()({ each: "b" }),
    },
    b: {},
  })
  expect(at(watched.step("a", { type: "feed.each", data: 42 }))).toEqual({ state: "b" })

  // Starting data has to match one member of its union.
  type Split = {
    open: { readonly mode: "one"; readonly a: number } | { readonly mode: "two"; readonly b: number }
  }
  machine<{ state: Split; event: { noop: void } }>()({
    // @ts-expect-error the data belongs to neither mode
    initial: { state: "open", data: { mode: "one", b: 2 } },
    states: {
      open: {
        noop: stay((s) => (s.mode === "one" ? { mode: s.mode, a: s.a } : { mode: s.mode, b: s.b })),
      },
    },
  })

  // An event keeps its payload on a route that does not read it.
  const explicitEvents: unknown[] = []
  const explicitPayload = machine<{
    state: { off: void; on: void }
    event: { toggle: { readonly source: string } }
  }>()({
    initial: "off",
    states: { off: { toggle: "on" }, on: { toggle: "off" } },
  })
  const epApp = actor(
    record(explicitPayload, ({ event }) => explicitEvents.push(event)),
    {},
  )
  epApp.view.send.toggle!({ source: "keyboard" })
  expect(explicitEvents).toEqual([{ type: "toggle", data: { source: "keyboard" } }])
  epApp.stop()

  const sharedEvents: unknown[] = []
  const sharedPayload = machine("a", {
    a: { go: "z" },
    c: { go: to("z", (_, e: { n: number }) => void e.n) },
    z: { next: "c" },
  })
  const spApp = actor(
    record(sharedPayload, ({ event }) => sharedEvents.push(event)),
    {},
  )
  spApp.view.send.go!({ n: 5 })
  expect(sharedEvents).toEqual([{ type: "go", data: { n: 5 } }])
  spApp.stop()

  // A mapper cannot add a field, even an undefined one.
  machine("a", {
    a: {
      // @ts-expect-error required extra property typed undefined is rejected
      go: to("b", () => ({ x: 1, extra: undefined as undefined })),
    },
    b: state<{ x: number }>(),
  })
})
