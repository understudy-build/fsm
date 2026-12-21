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
  sim.send({ _tag: "search", query: { city: "Paris" }, progress: 0 })
  const first = sim.job("lookup")
  sim.send("tick")
  sim.send("tick")
  expect(sim.get()).toEqual({ _tag: "busy", query: { city: "Paris" }, progress: 2 })
  expect(first.signal.aborted).toBe(false)
  sim.send({ _tag: "change", city: "Paris" })
  expect(first.resolve()).toBe(false)
  const repeated = sim.job("lookup")
  sim.send({ _tag: "change", city: "Lyon" })
  expect(repeated.resolve()).toBe(false)
  expect(sim.job("lookup").input).toEqual({ city: "Lyon" })
  expect(sim.job("lookup").resolve()).toBe(true)
  expect(sim.get()).toEqual({ _tag: "ready" })
})

test("typed inputs become parsed fields for pure steps, actors, timers and pending tasks", () => {
  const submitted = checkout.next.submit(purchase)
  expectTypeOf(submitted.state._tag).toEqualTypeOf<"review">()
  expectTypeOf(submitted.state.amount).toEqualTypeOf<number>()
  expectTypeOf(submitted.state.recurring).toEqualTypeOf<boolean>()
  expect(submitted.state).toEqual({
    _tag: "review",
    amount: 42,
    recurring: false,
    lines: purchase.lines,
  })
  expect(submitted.next["reserve.done"]().state).toEqual({ _tag: "paid", amount: 42 })
  const clock = virtualClock()
  const amounts: number[] = []
  const app = f
    .actor(checkout, {
      clock,
      tasks: {
        reserve: async (amount) => {
          expectTypeOf(amount).toEqualTypeOf<number>()
          amounts.push(amount)
        },
      },
    })
    .start()
  app.at("idle")!.submit(purchase)
  expect(app.get()).toEqual(submitted.state)
  expect(amounts).toEqual([42])
  const run = simulate(checkout)
  run.send({ _tag: "submit", ...purchase })
  expect(run.job("reserve").input).toBe(42)
  clock.advance(10)
  run.advance(10)
  expect(app.get()).toEqual({ _tag: "expired", amount: 42 })
  expect(run.get()).toEqual(app.get())
  app.stop()
})

test("schema failures preserve issues and leave the visit, subscribers and work untouched", () => {
  const bad = { amount: "bad", lines: [{ sku: "" }] }
  const result = order.safeParse(bad)
  if (result.success) throw new Error("expected invalid order")
  const errors = { name: "ValidationError", issues: result.error.issues }
  expect(() => checkout.next.submit(bad)).toThrow(f.ValidationError)
  expect(() => checkout.can("idle", { _tag: "submit", ...bad })).toThrow(
    expect.objectContaining(errors),
  )
  const app = f.actor(checkout, { tasks: { reserve: async () => {} } })
  const seen: string[] = []
  app.subscribe((state) => seen.push(state._tag))
  const buttons = app.at("idle")!
  expect(() => buttons.submit(bad)).toThrow(expect.objectContaining(errors))
  expect(app.at("idle")).toBe(buttons)
  expect(seen).toEqual([])
  buttons.submit(purchase)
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
  expect(model.next.choose(input).state).toEqual({ _tag: "selected", id: 0, active: false })
  const extra = { ...purchase, secret: true }
  expect(() => checkout.next.submit(extra)).toThrow(f.ValidationError)

  const open = f.machine("idle", {
    idle: { choose: "selected" },
    selected: f.schema(z.looseObject({ id: z.number() }))({ clear: "cleared" }),
    cleared: f.schema(z.object({}).transform(() => ({ count: 0 })))({}),
  })
  const selected = open.next.choose(input)
  expectTypeOf(selected.state.id).toEqualTypeOf<number>()
  expect(selected.state).toEqual({ _tag: "selected", ...input })
  expect(selected.next.clear().state).toEqual({ _tag: "cleared", count: 0 })
})

test("a schema can supply all required fields when an action omits its payload", () => {
  const cart = f.machine("empty", {
    empty: { add: "filled" },
    filled: f.schema(z.object({ gift: z.boolean().default(false) }))({}),
  })
  const added = cart.next.add()
  expectTypeOf(added.state.gift).toEqualTypeOf<boolean>()
  expect(added.state).toEqual({ _tag: "filled", gift: false })
  const basket = f.actor(cart)
  basket.at("empty")!.add({ gift: true })
  expect(basket.get()).toEqual({ _tag: "filled", gift: true })
})

test("exploration preserves the invalid input and the original issues for replay", () => {
  const event = { _tag: "submit" as const, ...purchase, lines: [{ sku: "" }] }
  const report = explore(checkout, {
    events: [event],
    tasks: { reserve: [{ value: undefined }] },
    invariants: {},
  })
  if (report._tag !== "crashed") throw new Error("expected invalid order")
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
  expect(await decode(schema, { name: " Ada " })).toEqual({ _tag: "ok", value: { name: "Ada" } })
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
        value === "locked" ? f.refuse("locked") : emit({ reading: value }, { _tag: "updated" }),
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
  const app = f
    .actor(model, {
      onOutput: () => updates.push(1),
      tasks: {
        poll: (_, { signal }) => {
          signals.push(signal)
          return new Promise<string>(() => {})
        },
      },
    })
    .start()
  app.attempt("open")
  expect(app.get()).toEqual({ _tag: "active", total: 2 })
  const controls = app.at("active")!
  controls.copy()
  expect(app.get()).toEqual({ _tag: "active", total: 3 })
  expect(controls.set({ value: "locked" })).toEqual({ _tag: "refused", reason: "locked" })
  expect(() => controls.set({ value: "bad" })).toThrow(f.ValidationError)
  expect(app.get()).toEqual({ _tag: "active", total: 3 })
  expect(signals).toHaveLength(1)
  expect(signals[0]!.aborted).toBe(false)
  expect(updates).toEqual([])
  controls.set({ value: "8" })
  expect(app.get()).toEqual({ _tag: "active", total: 9 })
  expect(updates).toEqual([1])
  app.stop()

  const loaded = model.next.restore({ reading: "0" })
  expect(loaded.next["poll.done"]({ value: "7" }).state).toEqual({ _tag: "active", total: 8 })
  expect(() => loaded.next["poll.done"]({ value: "failed" })).toThrow(f.ValidationError)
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
    if (state._tag !== "waiting") return
    app.attempt({ _tag: "save", name: "" })
    app.attempt({ _tag: "save", name: "Ada" })
  })
  app.attempt("begin")
  expect(errors).toMatchObject([{ _tag: "ValidationError", issues: [{ path: ["name"] }] }])
  expect(app.get()).toEqual({ _tag: "ready", name: "Ada" })
  app.stop()
})

test("initial snapshots already contain parsed fields and repeated entries start from input", () => {
  const entry = f.schema(
    z.strictObject({ text: z.string() }).transform(({ text }) => ({ length: text.length })),
  )
  const model = f.machine({ _tag: "ready", length: 1 }, { ready: entry({ edit: "ready" }) })
  const app = f.actor(model, { initial: { _tag: "ready", length: 2 } })
  expect(model.initial).toEqual({ _tag: "ready", length: 1 })
  expect(app.get()).toEqual({ _tag: "ready", length: 2 })
  app.at("ready")!.edit({ text: "Ada" })
  expect(app.get()).toEqual({ _tag: "ready", length: 3 })
})

test("a transformed field that would be lost on entry prevents the commit and its outputs", () => {
  const document = z
    .object({ id: z.string() })
    .transform(({ id }) => Object.defineProperty({ id }, "id", { enumerable: id !== "hidden" }))
  const model = f.machine("idle", {
    idle: {
      load: "ready",
      publish: f.to("ready", (_, { id }: { id: string }) => emit({ id }, { _tag: "published", id })),
    },
    ready: f.schema(document)({}),
  })
  const invalid = { id: "hidden" }
  const issue = expect.objectContaining({
    _tag: "ValidationError",
    issues: [{ message: expect.stringMatching(/enumerable/), path: ["id"] }],
  })
  expect(() => model.next.load(invalid)).toThrow(issue)

  const seen: unknown[] = []
  const outputs: unknown[] = []
  const app = f.actor(model, { onOutput: (output) => outputs.push(output) })
  app.subscribe((state) => seen.push(state))
  const initial = app.get()
  const controls = app.at("idle")!
  expect(() => controls.publish(invalid)).toThrow(issue)
  expect(app.get()).toBe(initial)
  expect(app.at("idle")).toBe(controls)
  expect(seen).toEqual([])
  expect(outputs).toEqual([])

  controls.publish({ id: "abc" })
  expect(seen).toEqual([{ _tag: "ready", id: "abc" }])
  expect(outputs).toEqual([{ _tag: "published", id: "abc" }])
  app.stop()
})

test("validation paths retain non-enumerable symbol keys", () => {
  const token = Symbol("token")
  const fields = z
    .object({ id: z.string() })
    .transform(({ id }) => Object.defineProperty({ [token]: id }, token, { enumerable: false }))
  const model = f.machine("idle", { idle: { load: "ready" }, ready: f.schema(fields)({}) })
  expect(() => model.next.load({ id: "abc" })).toThrow(
    expect.objectContaining({ issues: [expect.objectContaining({ path: [token] })] }),
  )
})

test("only plain field records can enter state, even for an untyped caller", () => {
  const fields = z.object({ id: z.string() })
  const external = fields.transform(({ id }): { id: string } => runInNewContext("({ id })", { id }))
  const model = f.machine("idle", {
    idle: { create: "created", import: "imported", load: "loaded" },
    loaded: f.schema(external)({}),
    // @ts-expect-error a JavaScript caller returned a Date instance instead of plain fields
    created: f.schema(fields.transform(() => new Date(0)))({}),
    // @ts-expect-error a JavaScript caller supplied a reserved tag
    imported: f.schema(z.object({}).transform(() => ({ _tag: "idle" })))({}),
  })
  expect(model.next.load({ id: "1" }).state).toEqual({ _tag: "loaded", id: "1" })
  expect(() => model.next.create({ id: "1" })).toThrow(/plain state fields/)
  expect(() => model.next.import()).toThrow(/without _tag/)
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
  sim.send({ _tag: "search", query: { city: "Paris" }, progress: 0 })
  const first = sim.job("lookup")
  sim.send("tick")
  expect(first.resolve()).toBe(false)
  expect(sim.job("lookup").input).toEqual({ city: "Lyon" })
})

test("a proxy reporting an absent ownKey fails with ValidationError instead of TypeError", () => {
  const proxySchema = {
    "~standard": {
      version: 1 as const,
      vendor: "test",
      validate: () => ({
        value: new Proxy({}, { ownKeys: () => ["ghost"] }),
      }),
    },
  }
  const model = f.machine("idle", {
    idle: { load: "ready" },
    ready: f.schema(proxySchema)({}),
  })
  expect(() => model.next.load()).toThrow(
    expect.objectContaining({
      _tag: "ValidationError",
      issues: [expect.objectContaining({ path: ["ghost"] })],
    }),
  )
})
