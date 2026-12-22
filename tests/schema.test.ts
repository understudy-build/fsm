import { at } from "./record.js"
import { emit } from "../src/output.js"
import { runInNewContext } from "node:vm"
import { expect, expectTypeOf, test } from "vitest"
import * as v from "valibot"
import { z } from "zod"
import * as f from "../src/index.js"
import { decode } from "../src/persist.js"
import { explore, simulate, virtualClock } from "../src/verify.js"

const order = z.strictObject({
  amount: z.string().regex(/^\d+$/).transform(Number),
  recurring: z.boolean().default(false),
  lines: z.array(z.object({ sku: z.string().min(1) })),
})

const checkout = f.machine("idle", {
  idle: { submit: "review" },
  review: f.schema(order)({
    reset: "idle",
    deadline: f.after(10, "expired"),
    reserve: f.task({ input: "amount", done: "paid", fail: "idle" }),
  }),
  expired: f.schema(v.object({ amount: v.number() }))({}),
  paid: f.schema(v.object({ amount: v.number() }))({}),
})

const purchase = { amount: "42", lines: [{ sku: "abc" }] }

test("the default input key keeps a request through schema clones and replaces it on a new query", () => {
  const search = f.machine("idle", {
    idle: { search: "busy" },
    busy: f.schema(z.object({ query: z.object({ city: z.string() }), progress: z.number() }))({
      tick: f.stay(({ query, progress }) => ({ query, progress: progress + 1 })),
      change: f.stay((_, { city }: { city: string }) => ({ query: { city }, progress: 0 })),
      lookup: f.task({
        input: "query",
        done: "ready",
        fail: "idle",
      }),
    }),
    ready: {},
  })
  const sim = simulate(search)
  sim.send("search", { query: { city: "Paris" }, progress: 0 })
  const first = sim.job("lookup")
  sim.send("tick")
  sim.send("tick")
  expect(sim.get()).toEqual({ state: "busy", data: { query: { city: "Paris" }, progress: 2 } })
  expect(first.signal.aborted).toBe(false)
  sim.send("change", { city: "Paris" })
  expect(first.resolve()).toBe(false)
  const repeated = sim.job("lookup")
  sim.send("change", { city: "Lyon" })
  expect(repeated.resolve()).toBe(false)
  expect(sim.job("lookup").input).toEqual({ city: "Lyon" })
  expect(sim.job("lookup").resolve()).toBe(true)
  expect(sim.get()).toEqual({ state: "ready" })
})

test("typed inputs become parsed fields for pure steps, actors, timers and pending tasks", () => {
  const submitted = checkout.next.submit(purchase)
  expectTypeOf(submitted.state).toEqualTypeOf<"review">()
  expectTypeOf(submitted.data.amount).toEqualTypeOf<number>()
  expectTypeOf(submitted.data.recurring).toEqualTypeOf<boolean>()
  expect(at(submitted)).toEqual({
    state: "review",
    data: { amount: 42, recurring: false, lines: purchase.lines },
  })
  expect(at(submitted.next["reserve.done"]())).toEqual({ state: "paid", data: { amount: 42 } })
  const clock = virtualClock()
  const amounts: number[] = []
  const app = f.actor(checkout, {
    clock,
    tasks: {
      reserve: async (amount) => {
        expectTypeOf(amount).toEqualTypeOf<number>()
        amounts.push(amount)
      },
    },
  })
  app.view.send.submit!(purchase)
  expect(app.get()).toEqual(at(submitted))
  expect(amounts).toEqual([42])
  const run = simulate(checkout)
  run.send("submit", purchase)
  expect(run.job("reserve").input).toBe(42)
  clock.advance(10)
  run.advance(10)
  expect(app.get()).toEqual({ state: "expired", data: { amount: 42 } })
  expect(run.get()).toEqual(app.get())
  app.stop()
})

test("schema failures preserve issues and leave the visit, subscribers and work untouched", () => {
  const bad = { amount: "bad", lines: [{ sku: "" }] }
  const result = order.safeParse(bad)
  if (result.success) throw new Error("expected invalid order")
  const errors = { name: "ValidationError", issues: result.error.issues }
  expect(() => checkout.next.submit(bad)).toThrow(f.ValidationError)
  expect(() => checkout.can("idle", { type: "submit", data: bad })).toThrow(
    expect.objectContaining(errors),
  )
  const app = f.actor(checkout, { tasks: { reserve: async () => {} } })
  const seen: string[] = []
  app.subscribe((state) => seen.push(state.state))
  const buttons = app.view.send
  expect(() => buttons.submit!(bad)).toThrow(expect.objectContaining(errors))
  expect(app.view.send).toBe(buttons)
  expect(seen).toEqual([])
  buttons.submit!(purchase)
  expect(seen).toEqual(["review"])
  app.stop()
})

test("a schema controls extra fields and never receives the FSM tag", () => {
  const shape = v.object({ id: v.number(), active: v.optional(v.boolean()) })
  const model = f.machine("idle", {
    idle: { choose: "selected" },
    selected: f.schema(shape)({}),
  })
  const input = { id: 0, active: false, secret: "discard" }
  expect(at(model.next.choose(input))).toEqual({ state: "selected", data: { id: 0, active: false } })
  const extra = { ...purchase, secret: true }
  expect(() => checkout.next.submit(extra)).toThrow(f.ValidationError)

  const open = f.machine("idle", {
    idle: { choose: "selected" },
    selected: f.schema(z.looseObject({ id: z.number() }))({ clear: "cleared" }),
    cleared: f.schema(z.object({}).transform(() => ({ count: 0 })))({}),
  })
  const selected = open.next.choose(input)
  expectTypeOf(selected.data.id).toEqualTypeOf<number>()
  expect(at(selected)).toEqual({ state: "selected", data: input })
  expect(at(selected.next.clear({}))).toEqual({ state: "cleared", data: { count: 0 } })
})

test("a schema can supply all required fields when a payload omits them", () => {
  const cart = f.machine("empty", {
    empty: { add: "filled" },
    filled: f.schema(z.object({ gift: z.boolean().default(false) }))({}),
  })
  const added = cart.next.add({})
  expectTypeOf(added.data.gift).toEqualTypeOf<boolean>()
  expect(at(added)).toEqual({ state: "filled", data: { gift: false } })
  const basket = f.actor(cart)
  basket.view.send.add!({ gift: true })
  expect(basket.get()).toEqual({ state: "filled", data: { gift: true } })
})

test("exploration preserves the invalid input and the original issues for replay", () => {
  const event = { type: "submit" as const, data: { ...purchase, lines: [{ sku: "" }] } }
  const report = explore(checkout, {
    events: [event],
    tasks: { reserve: [{ value: undefined }] },
    invariants: {},
  })
  if (report.status !== "crashed") throw new Error("expected invalid order")
  expect(report.cause).toBeInstanceOf(f.ValidationError)
  expect(report.trace).toEqual([{ kind: "send", event }])
  expect(() => simulate(checkout, report.trace)).toThrow(
    expect.objectContaining({ issues: [expect.objectContaining({ path: ["lines", 0, "sku"] })] }),
  )
})

test("async validators belong at the decode boundary, including rejected promises", async () => {
  const schema = v.pipeAsync(
    v.object({ name: v.string() }),
    v.transformAsync(async ({ name }) => {
      if (!name) throw new Error("offline")
      return { name: name.trim() }
    }),
  )
  const model = f.machine("idle", { idle: { load: "ready" }, ready: f.schema(schema)({}) })
  for (const name of ["", " Ada "]) {
    expect(() => model.next.load({ name })).toThrow(/synchronously/)
  }
  expect(await decode(schema, { name: " Ada " })).toEqual({ status: "ok", value: { name: "Ada" } })
})

test("mapped entries and updates validate once before committing or delivering outputs", () => {
  const meter = z
    .strictObject({ reading: z.string().regex(/^\d+$/) })
    .transform(({ reading }) => ({ total: Number(reading) + 1 }))
  const model = f.machine("idle", {
    idle: {
      open: f.to("active", () => ({ reading: "1" })),
      restore: "active",
    },
    active: f.schema(meter)({
      copy: f.stay(({ total }) => ({ reading: String(total) })),
      set: f.stay((_, { value }: { value: string }) =>
        value === "locked" ? f.refuse("locked") : emit({ reading: value }, { type: "updated" }),
      ),
      poll: f.task<string>()({
        key: () => 0,
        done: f.to("active", (_, reading) => ({ reading })),
        fail: "idle",
      }),
    }),
  })
  const updates: number[] = []
  const signals: AbortSignal[] = []
  const app = f.actor(model, {
    onOutput: () => updates.push(1),
    tasks: {
      poll: (_, { signal }) => {
        signals.push(signal)
        return new Promise<string>(() => {})
      },
    },
  })
  app.attempt("open")
  expect(app.get()).toEqual({ state: "active", data: { total: 2 } })
  const controls = app.view.send
  controls.copy!()
  expect(app.get()).toEqual({ state: "active", data: { total: 3 } })
  expect(controls.set!({ value: "locked" })).toEqual({ status: "refused", reason: "locked" })
  expect(() => controls.set!({ value: "bad" })).toThrow(f.ValidationError)
  expect(app.get()).toEqual({ state: "active", data: { total: 3 } })
  expect(signals).toHaveLength(1)
  expect(signals[0]!.aborted).toBe(false)
  expect(updates).toEqual([])
  controls.set!({ value: "8" })
  expect(app.get()).toEqual({ state: "active", data: { total: 9 } })
  expect(updates).toEqual([1])
  app.stop()

  const loaded = model.next.restore({ reading: "0" })
  expect(at(loaded.next["poll.done"]("7"))).toEqual({ state: "active", data: { total: 8 } })
  expect(() => loaded.next["poll.done"]("failed")).toThrow(f.ValidationError)
})

test("queued validation issues reach onError without swallowing the next send", () => {
  const name = f.schema(z.strictObject({ name: z.string().min(1) }))
  const model = f.machine("idle", {
    idle: { begin: "waiting" },
    waiting: { save: "ready" },
    ready: name({}),
  })
  const errors: unknown[] = []
  const app = f.actor(model, { onError: (cause) => errors.push(cause) })
  app.subscribe((state) => {
    if (state.state !== "waiting") return
    app.attempt("save", { name: "" })
    app.attempt("save", { name: "Ada" })
  })
  app.attempt("begin")
  expect(errors).toMatchObject([{ name: "ValidationError", issues: [{ path: ["name"] }] }])
  expect(app.get()).toEqual({ state: "ready", data: { name: "Ada" } })
  app.stop()
})

test("initial snapshots already contain parsed fields and repeated entries start from input", () => {
  const entry = f.schema(
    z.strictObject({ text: z.string() }).transform(({ text }) => ({ length: text.length })),
  )
  const model = f.machine("ready", { length: 1 }, { ready: entry({ edit: f.to("ready") }) })
  const app = f.actor(model, { initial: { state: "ready", data: { length: 2 } } })
  expect(model.initial).toEqual({ state: "ready", data: { length: 1 } })
  expect(app.get()).toEqual({ state: "ready", data: { length: 2 } })
  app.view.send.edit!({ text: "Ada" })
  expect(app.get()).toEqual({ state: "ready", data: { length: 3 } })
})

test("rejected data prevents the commit and its outputs", () => {
  const model = f.machine("idle", {
    idle: {
      publish: f.to("ready", (_, id: string) => emit({ id }, { type: "published", id })),
    },
    ready: f.schema(z.object({ id: z.string().min(1) }))({}),
  })
  const seen: unknown[] = []
  const outputs: unknown[] = []
  const app = f.actor(model, { onOutput: (output) => outputs.push(output) })
  app.subscribe((state) => seen.push(state))
  const initial = app.get()
  const controls = app.view.send
  expect(() => controls.publish!("")).toThrow(f.ValidationError)
  expect(app.get()).toBe(initial)
  expect(app.view.send).toBe(controls)
  expect(seen).toEqual([])
  expect(outputs).toEqual([])

  controls.publish!("abc")
  expect(seen).toEqual([{ state: "ready", data: { id: "abc" } }])
  expect(outputs).toEqual([{ type: "published", id: "abc" }])
  app.stop()
})

test("a state stores a schema's output as it is, whatever its type or realm", () => {
  const fields = z.object({ id: z.string() })
  const foreign = fields.transform(({ id }): { id: string } => runInNewContext("({ id })", { id }))
  const model = f.machine("idle", {
    idle: { create: "created", load: "loaded" },
    loaded: f.schema(foreign)({}),
    created: f.schema(z.number().transform((time) => new Date(time)))({}),
  })
  expect(at(model.next.load({ id: "1" }))).toEqual({ state: "loaded", data: { id: "1" } })
  expect(model.next.create(1234).data.getTime()).toBe(1234)
})

test("a schema transform can change a retained input and replace its request", () => {
  const search = f.machine("idle", {
    idle: { search: "busy" },
    busy: f.schema(
      z
        .object({ query: z.object({ city: z.string() }), progress: z.number() })
        .transform(({ query, progress }) => ({
          query: { city: progress ? "Lyon" : query.city },
          progress,
        })),
    )({
      tick: f.stay(({ query, progress }) => ({ query, progress: progress + 1 })),
      lookup: f.task({ input: "query", done: "idle", fail: "idle" }),
    }),
  })
  const sim = simulate(search)
  sim.send("search", { query: { city: "Paris" }, progress: 0 })
  const first = sim.job("lookup")
  sim.send("tick")
  expect(first.resolve()).toBe(false)
  expect(sim.job("lookup").input).toEqual({ city: "Lyon" })
})
