import { expect, expectTypeOf, test } from "vitest"
import {
  actor,
  after,
  emit,
  field,
  machine,
  refuse,
  request,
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
    const pending = paid.next["paying.done"]({ value: "challenged" })
    const redirect = pending.next["confirming.done"]({ value: { _tag: "redirect", url: "/3ds" } })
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
  expect(drafts.step(saving, "saving.done")).toEqual(previousDrafts.step(saving, "saving.done"))
  expect(drafts.step(saving, { _tag: "saving.fail", error: "offline" })).toEqual(
    previousDrafts.step(saving, { _tag: "saving.fail", error: "offline" }),
  )
})

test("a direct input only copies declared fields and never carries an old optional value", () => {
  const customer = state({ id: "number", "vip?": "boolean", contacts: field<readonly string[]>() })
  const m = machine("empty", {
    empty: { choose: "selected" },
    selected: customer({ choose: "selected", reset: "empty" }),
  })
  const input = { id: 0, vip: false, contacts: ["email"], secret: "should not leak" }
  const selected = m.next.choose(input)
  expect(selected.state).toEqual({ _tag: "selected", id: 0, vip: false, contacts: ["email"] })
  const next = selected.next.choose({ id: 1, contacts: [] })
  expect(next.state).toEqual({ _tag: "selected", id: 1, contacts: [] })
  expectTypeOf(next.state.contacts).toEqualTypeOf<readonly string[]>()
  expectTypeOf<EventOf<typeof m>["_tag"]>().toEqualTypeOf<"choose" | "reset">()
  expectTypeOf<StateOf<typeof m>["_tag"]>().toEqualTypeOf<"empty" | "selected">()
  expect(next.next.reset().state).toEqual(m.initial)
})

test("undefined optional fields disappear on direct entry and when a deadline carries the state", () => {
  const customer = state({ id: "number", "vip?": "boolean" })
  const model = machine("idle", {
    idle: { select: "waiting" },
    waiting: customer({ [after]: [10, "done"] }),
    done: customer({}),
  })
  const fields = { id: 1, vip: undefined }
  // @ts-expect-error Valid in consumers with exactOptionalPropertyTypes disabled.
  expect(model.next.select(fields).state).toStrictEqual({ _tag: "waiting", id: 1 })
  // @ts-expect-error A restored snapshot can also contain explicit undefined.
  expect(model.step({ _tag: "waiting", ...fields }, "waiting.after").state).toStrictEqual({
    _tag: "done",
    id: 1,
  })
})

test("deadlines and matched replies carry only selected source fields, even when a result has the same keys", async () => {
  const entry = state({ id: "number", secret: "string" })
  const priced = state({ id: "number" })
  const quote = request<{ _tag: "ok"; id: number }>()
  const checkout = machine("idle", {
    idle: { open: "waiting" },
    waiting: entry({ [task]: quote({ input: "id", match: { ok: "approved" }, fail: "idle" }) }),
    approved: priced({ [after]: [5, "expired"] }),
    expired: priced({}),
  })
  const clock = virtualClock()
  const ids: number[] = []
  const store = actor(checkout, {
    clock,
    work: {
      waiting: async (id) => {
        expectTypeOf(id).toEqualTypeOf<number>()
        ids.push(id)
        return { _tag: "ok", id: 100 }
      },
    },
  }).start()
  store.at("idle")!.open({ id: 0, secret: "temporary" })
  expect(await store.waitFor("approved")).toEqual({ _tag: "approved", id: 0 })
  expect(ids).toEqual([0])
  clock.advance(5)
  expect(store.get()).toEqual({ _tag: "expired", id: 0 })
  store.stop()
})

test("reducer annotations define an input and preserve branch-specific domain errors", () => {
  const counter = state({ n: "number" })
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

test("empty, hostile and oversized shapes behave as declared", () => {
  const identified = state({ constructor: "number", ["__proto__"]: "string" })
  const m = machine("idle", { idle: { constructor: "picked" }, picked: identified({}) })
  const data = { constructor: 1, ["__proto__"]: "x" }
  expect(m.next.constructor(data).state).toEqual({ _tag: "picked", ...data })
  expect(Object.getPrototypeOf(m.next.constructor(data).state)).toBe(Object.prototype)
  // @ts-expect-error a JavaScript caller skipped the required values
  expect(() => m.next.constructor({})).toThrow(/Missing/)
  // @ts-expect-error primitive kinds are checked for direct input
  expect(() => m.next.constructor({ ...data, constructor: "bad" })).toThrow(/number/)
  // @ts-expect-error the tag belongs to the machine
  expect(() => state({ _tag: "string" })).toThrow(/Invalid/)
  // @ts-expect-error duplicate optional and required field
  expect(() => state({ n: "number", "n?": "number" })).toThrow(/duplicate/)
  expect(() => state({ ["x".repeat(100000)]: "string" })).not.toThrow()
})

test("ordered choices can fall through to a field-bearing destination", () => {
  const waiting = state({ id: "number" })
  const m = machine("idle", {
    idle: { start: [to("idle", (_, e: { id: number }) => (e.id < 0 ? {} : skip)), "waiting"] },
    waiting: waiting({}),
  })
  expect(m.next.start({ id: 42 }).state).toEqual({ _tag: "waiting", id: 42 })
  expect(m.next.start({ id: -1 }).state).toEqual({ _tag: "idle" })
})

test("incomplete rows and activities fail when the machine is defined", () => {
  // @ts-expect-error a shape still needs its events
  expect(() => machine("idle", { idle: state({ id: "string" }) })).toThrow(/event table for "idle"/)
  // @ts-expect-error a deadline needs a destination
  expect(() => machine("idle", { idle: { [after]: [10] } })).toThrow(/delay and a destination/)
  // @ts-expect-error a task needs a failure edge
  expect(() => machine("idle", { idle: { [task]: { done: "idle" } } })).toThrow(/needs fail/)
})

test("a queued edit inherits its payload from a later row and keeps the current visit", () => {
  const draft = state({ draft: "string" })
  const writing = state({ current: "string", "queued?": "string" })
  const save = draft.to("saving", ({ draft }) => {
    expectTypeOf(draft).toEqualTypeOf<string>()
    return { current: draft.trim() }
  })
  const editor = machine("idle", {
    saving: (on) =>
      on(writing, {
        edit: stay(({ current, queued }, input) => {
          expectTypeOf(current).toEqualTypeOf<string>()
          expectTypeOf(queued).toEqualTypeOf<string | undefined>()
          expectTypeOf(input.draft).toEqualTypeOf<string>()
          expect(Object.keys(input)).toEqual(["draft"])
          return { current, queued: input.draft.trim() }
        }),
      }),
    idle: { edit: "editing" },
    editing: draft({ save }),
  })
  const saving = editor.next.edit({ draft: " A " }).next.save()
  expect(saving.state).toEqual({ _tag: "saving", current: "A" })
  const pasted = { draft: " B ", current: "must not replace A" }
  const queued = saving.next.edit(pasted)
  expectTypeOf(queued.kind).toEqualTypeOf<"stay">()
  expect(queued.state).toEqual({ _tag: "saving", current: "A", queued: "B" })
  // @ts-expect-error a JavaScript caller supplied the wrong kind while saving
  expect(() => saving.next.edit({ draft: 5 })).toThrow(/Expected "draft" on "edit" to be string/)
})

test("two rows can share a shaped event and a mapper input without mixing their payloads", () => {
  const item = state({ title: "string", "pages?": "number", format: field<"book" | "article">() })
  const position = state({ page: "number" })
  const reader = machine("closed", {
    closed: {
      open: "reading",
      jump: to("preview", (_, { page }: { page: number }) => ({ page })),
    },
    reading: item({}),
    preview: (on) =>
      on(position, {
        jump: stay((_, { page }) => {
          expectTypeOf(page).toEqualTypeOf<number>()
          return { page: Math.max(1, page) }
        }),
        open: to("marked", ({ page }, { pages, format }) => {
          expectTypeOf(pages).toEqualTypeOf<number | undefined>()
          expectTypeOf(format).toEqualTypeOf<"book" | "article">()
          return { page: format === "book" ? Math.min(page, pages ?? page) : 1 }
        }),
      }),
    marked: (on) =>
      on(position, {
        open: stay(({ page }, { title }) => {
          expectTypeOf(title).toEqualTypeOf<string>()
          return title.trim() ? { page } : refuse("missing title")
        }),
      }),
  })
  const preview = reader.next.jump({ page: 10 }).next.jump({ page: 7 })
  const marked = preview.next.open({ title: "Book", format: "book", pages: 5 })
  expect(marked.state).toEqual({ _tag: "marked", page: 5 })
  const result = marked.next.open({ title: "", format: "article" })
  if (result._tag !== "refused") throw Error("accepted an empty title")
  expectTypeOf(result.reason).toEqualTypeOf<"missing title">()
  expect(result.reason).toBe("missing title")
})
