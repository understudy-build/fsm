import { expect, expectTypeOf, test } from "vitest"
import {
  ValidationError,
  waitFor,
  actor,
  after,
  emit,
  machine,
  refuse,
  skip,
  state,
  stay,
  task,
  to,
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
  expect(drafts.plans).toEqual(previousDrafts.plans)
  const saving = { _tag: "saving", current: "A", queued: "" } as const
  expect(drafts.step(saving, "save.done")).toEqual(previousDrafts.step(saving, "save.done"))
  expect(drafts.step(saving, { _tag: "save.fail", error: "offline" })).toEqual(
    previousDrafts.step(saving, { _tag: "save.fail", error: "offline" }),
  )
})

test("a projector owns input checks, optional fields and the fields allowed through a deadline", () => {
  type Customer = { id: number; vip?: boolean; contacts: readonly string[] }
  const customer = state(({ id, vip, contacts }: Customer) => {
    if (typeof id !== "number") throw new TypeError("Expected id")
    return { id, ...(vip === undefined ? {} : { vip }), contacts }
  })
  const m = machine("empty", {
    empty: { choose: "selected" },
    selected: customer({ choose: "selected", reset: "empty", expiry: after(10, "expired") }),
    expired: state(({ id }: { id: number }) => ({ id }))({}),
  })
  const input = { id: 0, vip: false, contacts: ["email"], secret: "should not leak" }
  const selected = m.next.choose(input)
  expect(selected.state).toEqual({ _tag: "selected", id: 0, vip: false, contacts: ["email"] })
  const next = selected.next.choose({ id: 1, contacts: [] })
  expect(next.state).toEqual({ _tag: "selected", id: 1, contacts: [] })
  expect(next.next["expiry.after"]().state).toEqual({ _tag: "expired", id: 1 })
  expectTypeOf(next.state.contacts).toEqualTypeOf<readonly string[]>()
  expectTypeOf<EventOf<typeof m>["_tag"]>().toEqualTypeOf<"choose" | "reset" | "expiry.after">()
  expectTypeOf<StateOf<typeof m>["_tag"]>().toEqualTypeOf<"empty" | "selected" | "expired">()
  // @ts-expect-error a JavaScript caller skipped the required values
  expect(() => m.next.choose({})).toThrow(/Expected id/)
})

test("a named task selects its input and carries source fields even when a result has the same keys", async () => {
  const entry = state(({ id, secret }: { id: number; secret: string }) => ({ id, secret }))
  const priced = state(({ id }: { id: number }) => ({ id }))
  const checkout = machine("idle", {
    idle: { open: "waiting" },
    waiting: entry({
      quote: task<{ _tag: "ok"; id: number }>()({
        input: "id",
        match: { ok: "approved" },
        fail: "idle",
      }),
    }),
    approved: priced({ expiry: after(5, "expired") }),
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
  const app = actor(m, { onOutput: { added: ({ amount }) => amounts.push(amount) } })
  app.at("ready")!.add({ amount: 5 })
  expect(app.get()).toEqual({ _tag: "ready", n: 5 })
  expect(amounts).toEqual([5])
})

test("ordered choices can fall through to a field-bearing destination", () => {
  const waiting = state(({ id }: { id: number }) => ({ id }))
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
  expect(app.send({ _tag: "pay", invoice: "II" })).toEqual({ _tag: "ignored" })
  // @ts-expect-error JavaScript callers cannot send generated replies
  expect(() => app.send({ _tag: "pay.done", value: "paid" })).toThrow(/Internal event/)
})

test("trusted rows copy optional fields and a projector can select a subset", () => {
  type Caption = { caption?: string }
  const blank = machine("idle", { idle: { edit: "draft" }, draft: state<Caption>()({}) })
  expect(blank.next.edit({ caption: "draft" }).state).toEqual({ _tag: "draft", caption: "draft" })
  expect(blank.next.edit().state).toEqual({ _tag: "draft" })
  const app = actor(blank)
  app.at("idle")!.edit()
  expect(app.get()).toEqual({ _tag: "draft" })

  const caption = state((fields: Caption) =>
    fields.caption === undefined ? {} : { caption: fields.caption },
  )
  const projected = machine("idle", { idle: { edit: "draft" }, draft: caption({}) })
  const input = { caption: "keep this", private: true }
  expect(projected.next.edit().state).toEqual({ _tag: "draft" })
  const edited = projected.next.edit(input)
  expect(edited.state).toEqual({ _tag: "draft", caption: "keep this" })
  const editor = actor(projected)
  editor.at("idle")!.edit(input)
  expect(editor.get()).toEqual(edited.state)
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
