import { runInNewContext } from "node:vm"

import * as v from "valibot"
import { expect, expectTypeOf, test } from "vitest"
import { z } from "zod"

import { child, parallel, position } from "../src/compose.js"
import * as f from "../src/index.js"
import { decode } from "../src/persist.js"
import { explore, simulate, virtualClock } from "../src/verify.js"
import { emit, waitFor, when } from "../src/workflow.js"
import { accepted, at } from "./record.js"

const order = z.strictObject({
  amount: z.string().regex(/^\d+$/).transform(Number),
  recurring: z.boolean().default(false),
  lines: z.array(z.object({ sku: z.string().min(1) })),
})

const checkout = f.machine("idle", {
  idle: { submit: "review" },
  review: f.on(f.schema(order), {
    reset: "idle",
    revise: f.stay(),
    deadline: f.after(
      10,
      f.to("expired", ({ amount }) => ({ amount })),
    ),
    reserve: f.task({
      input: "amount",
      done: f.to("paid", ({ amount }) => ({ amount })),
      fail: "idle",
    }),
  }),
  expired: f.schema(v.object({ amount: v.number() })),
  paid: f.schema(v.object({ amount: v.number() })),
})

const purchase = { amount: "42", lines: [{ sku: "abc" }] }

test("the default input key keeps a request through schema clones and replaces it on a new query", () => {
  const search = f.machine("idle", {
    idle: { search: "busy" },
    busy: f.on(
      f.schema(z.object({ query: z.object({ city: z.string() }), progress: z.number() })),
      {
        tick: f.stay(({ query, progress }) => ({ query, progress: progress + 1 })),
        change: f.stay((_, { city }: { city: string }) => ({ query: { city }, progress: 0 })),
        lookup: f.task({
          input: "query",
          done: "ready",
          fail: "idle",
        }),
      },
    ),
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
  const submitted = accepted(checkout.next.submit(purchase))
  expectTypeOf(submitted.state).toEqualTypeOf<"review">()
  expectTypeOf(submitted.data.amount).toEqualTypeOf<number>()
  expectTypeOf(submitted.data.recurring).toEqualTypeOf<boolean>()
  expect(at(submitted)).toEqual({
    state: "review",
    data: { amount: 42, recurring: false, lines: purchase.lines },
  })
  expect(at(accepted(submitted.next["reserve.done"]()))).toEqual({
    state: "paid",
    data: { amount: 42 },
  })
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

test("a refused edit keeps the original deadline and reservation", () => {
  const run = simulate(checkout)
  run.send("submit", purchase)
  const reservation = run.job("reserve")
  run.advance(6)
  run.send("revise", { ...purchase, amount: "free" })
  expect(run.steps.at(-1)?.step).toMatchObject({
    status: "refused",
    reason: { type: "invalid", state: "review" },
  })
  expect(reservation.signal.aborted).toBe(false)
  run.advance(4)
  expect(run.get()).toEqual({ state: "expired", data: { amount: 42 } })
  expect(reservation.signal.aborted).toBe(true)
})

test("a refused submit preserves the draft and settles every way of following the send", async () => {
  const bad = { amount: "bad", lines: [{ sku: "" }] }
  const result = order.safeParse(bad)
  if (result.success) throw new Error("expected invalid order")
  const refused = {
    status: "refused",
    reason: { type: "invalid", state: "review", issues: result.error.issues },
  }
  expect(checkout.next.submit(bad)).toEqual(refused)
  expect(checkout.can("idle", { type: "submit", data: bad })).toBe(false)
  const amounts: number[] = []
  const app = f.actor(checkout, {
    tasks: {
      reserve: async (amount) => {
        amounts.push(amount)
      },
    },
    onError: (cause) => {
      throw cause
    },
  })
  const seen: string[] = []
  app.subscribe((state) => seen.push(state.state))
  const view = app.view
  if (view.state !== "idle") throw Error()
  expect(app.can("submit", bad)).toBe(false)
  const step = view.send.submit(bad)
  const resultOfSend = waitFor(step, "review")
  expect(step).toEqual(refused)
  expect(await resultOfSend).toEqual(refused)
  expect(await step.tasks.reserve).toEqual(refused)
  expect(await step.settled).toEqual({ reserve: refused })
  expect(app.view).toBe(view)
  expect(seen).toEqual([])
  expect(amounts).toEqual([])
  view.send.submit(purchase)
  expect(seen).toEqual(["review"])
  expect(amounts).toEqual([42])
  app.stop()
})

test("a schema controls extra fields and never receives the FSM tag", () => {
  const shape = v.object({ id: v.number(), active: v.optional(v.boolean()) })
  const model = f.machine("idle", {
    idle: { choose: "selected" },
    selected: f.schema(shape),
  })
  const input = { id: 0, active: false, secret: "discard" }
  expect(at(accepted(model.next.choose(input)))).toEqual({
    state: "selected",
    data: { id: 0, active: false },
  })
  const extra = { ...purchase, secret: true }
  expect(checkout.next.submit(extra).status).toBe("refused")

  const open = f.machine("idle", {
    idle: { choose: "selected" },
    selected: f.on(f.schema(z.looseObject({ id: z.number() })), { clear: "cleared" }),
    cleared: f.schema(z.object({}).transform(() => ({ count: 0 }))),
  })
  const selected = accepted(open.next.choose(input))
  expectTypeOf(selected.data.id).toEqualTypeOf<number>()
  expect(at(selected)).toEqual({ state: "selected", data: input })
  expect(at(accepted(selected.next.clear({})))).toEqual({ state: "cleared", data: { count: 0 } })
})

test("a schema can supply all required fields when a payload omits them", () => {
  const cart = f.machine("empty", {
    empty: { add: "filled" },
    filled: f.schema(z.object({ gift: z.boolean().default(false) })),
  })
  const added = accepted(cart.next.add({}))
  expectTypeOf(added.data.gift).toEqualTypeOf<boolean>()
  expect(at(added)).toEqual({ state: "filled", data: { gift: false } })
  const basket = f.actor(cart)
  basket.view.send.add!({ gift: true })
  expect(basket.get()).toEqual({ state: "filled", data: { gift: true } })
})

test("exploration and replay treat invalid input as an ordinary refusal", () => {
  const event = { type: "submit" as const, data: { ...purchase, lines: [{ sku: "" }] } }
  const report = explore(checkout, {
    events: [event],
    tasks: { reserve: [{ value: undefined }] },
    depth: 1,
    invariants: { "invalid orders stay idle": (view) => view.get().state === "idle" },
  })
  // The refusal changed nothing, so the search has no new situation to go on from.
  expect(report).toEqual({ status: "checked", schedules: 2 })
  const replay = simulate(checkout, [{ kind: "send", event }])
  expect(replay.steps[0]?.step).toMatchObject({
    status: "refused",
    reason: { type: "invalid", state: "review", issues: [{ path: ["lines", 0, "sku"] }] },
  })
  expect(replay.get()).toEqual({ state: "idle" })
})

test("a region's schema can refuse a shared event before any sibling moves", () => {
  const meter = f.machine("idle", { idle: { submit: f.to("busy", () => {}) }, busy: {} })
  const form = f.machine("draft", {
    draft: { submit: "saving", reset: f.stay() },
    saving: f.schema(z.string().min(1)),
  })
  const model = f.machine("open", { open: parallel({ meter, form }) })
  const app = f.actor(model)
  const before = app.get()
  const step = app.view.send.submit("")
  expectTypeOf<Extract<typeof step, { status: "refused" }>["reason"]>().toEqualTypeOf<
    f.Invalid<"saving">
  >()
  expect(step).toMatchObject({ status: "refused", reason: { type: "invalid", state: "saving" } })
  expect(app.get()).toBe(before)
  const reset = app.view.send.reset()
  expectTypeOf<Extract<typeof reset, { status: "refused" }>>().toBeNever()
  expect(reset.status).toBe("accepted")
  app.view.send.submit("Title")
  expect(app.get().data.meter.state).toBe("busy")
  app.stop()
})

test("an invalid child completion closes the child and keeps the parent in place", () => {
  const form = f.machine("draft", { draft: { submit: "sent" }, sent: f.data<string> })
  const panel = f.machine("open", {
    open: { form: child(form, { done: { sent: "saved" } }) },
    saved: f.schema(z.string().min(1, "Add a title")),
  })
  const before = position(panel)
  if (!before.hasChild("form")) throw Error("missing form")
  const step = before.advance("form", (c) => {
    if (!c.is("draft")) throw Error("expected draft")
    return c.next.submit("")
  })
  expectTypeOf(step.refusals).toEqualTypeOf<readonly f.Invalid<"saved">[]>()
  expect(step).toMatchObject({
    state: "open",
    kind: "stay",
    refusals: [{ type: "invalid", state: "saved" }],
  })
  expect(step.position.hasChild("form")).toBe(false)
  const errors: unknown[] = []
  const app = f.actor(panel, { onError: (cause) => errors.push(cause) })
  app.children.form!.view.send.submit!("")
  expect(app.get()).toEqual({ state: "open" })
  expect(app.children.form).toBeUndefined()
  expect(errors).toEqual([expect.any(f.ValidationError)])
  expect(errors[0]).toMatchObject({ issues: [{ message: "Add a title" }] })
  app.stop()
})

test("an automatic rule that fails validation leaves the next rule eligible", () => {
  const model = f.machine("idle", {
    idle: { start: "checking" },
    checking: {
      submit: when(
        () => true,
        f.to("saved", () => ""),
      ),
      fallback: when(() => true, "draft"),
    },
    saved: f.schema(z.string().min(1)),
    draft: {},
  })
  expectTypeOf<f.ReasonOf<typeof model>>().toBeNever()
  expect(model.next.start().state).toBe("draft")
})

test("exceptions thrown by a validator are still defects", () => {
  const defect = new Error("broken transform")
  const model = f.machine("idle", {
    idle: { submit: "ready" },
    ready: f.schema(
      v.pipe(
        v.string(),
        v.transform((): string => {
          throw defect
        }),
      ),
    ),
  })
  expect(() => model.next.submit("title")).toThrow(defect)
  const app = f.actor(model)
  expect(() => app.view.send.submit!("title")).toThrow(defect)
  expect(app.get()).toEqual({ state: "idle" })
  app.stop()
})

test("async validators belong at the decode boundary, including rejected promises", async () => {
  const schema = v.pipeAsync(
    v.object({ name: v.string() }),
    v.transformAsync(async ({ name }) => {
      if (!name) throw new Error("offline")
      return { name: name.trim() }
    }),
  )
  const model = f.machine("idle", { idle: { load: "ready" }, ready: f.schema(schema) })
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
    active: f.on(f.schema(meter), {
      copy: f.stay(({ total }) => ({ reading: String(total) })),
      set: f.stay((_, { value }: { value: string }) =>
        value === "locked" ? f.refuse("locked") : emit({ reading: value }, { type: "updated" }),
      ),
      poll: f.task(f.data<string>, {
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
  expect(controls.set!({ value: "bad" })).toMatchObject({
    status: "refused",
    reason: { type: "invalid", state: "active" },
  })
  expect(app.get()).toEqual({ state: "active", data: { total: 3 } })
  expect(signals).toHaveLength(1)
  expect(signals[0]!.aborted).toBe(false)
  expect(updates).toEqual([])
  controls.set!({ value: "8" })
  expect(app.get()).toEqual({ state: "active", data: { total: 9 } })
  expect(updates).toEqual([1])
  app.stop()

  const loaded = accepted(model.next.restore({ reading: "0" }))
  expect(at(accepted(loaded.next["poll.done"]("7")))).toEqual({
    state: "active",
    data: { total: 8 },
  })
  expect(loaded.next["poll.done"]("failed").status).toBe("refused")
})

test("a queued invalid send settles as refused without swallowing the next send", async () => {
  const name = f.schema(z.strictObject({ name: z.string().min(1) }))
  const model = f.machine("idle", {
    idle: { begin: "waiting" },
    waiting: { save: "ready" },
    ready: name,
  })
  const errors: unknown[] = []
  const app = f.actor(model, { onError: (cause) => errors.push(cause) })
  const results: Promise<unknown>[] = []
  app.subscribe((state) => {
    if (state.state !== "waiting") return
    const save = app.view.send.save!
    const invalid = save({ name: "" })
    expect(invalid.status).toBe("queued")
    results.push(waitFor(invalid, "ready"))
    save({ name: "Ada" })
  })
  app.attempt("begin")
  expect(await Promise.all(results)).toMatchObject([
    {
      status: "refused",
      reason: { type: "invalid", state: "ready", issues: [{ path: ["name"] }] },
    },
  ])
  expect(errors).toEqual([])
  expect(app.get()).toEqual({ state: "ready", data: { name: "Ada" } })
  app.stop()
})

test("initial snapshots already contain parsed fields and repeated entries start from input", () => {
  const entry = f.schema(
    z.strictObject({ text: z.string() }).transform(({ text }) => ({ length: text.length })),
  )
  const model = f.machine(
    { state: "ready", data: { length: 1 } },
    { ready: f.on(entry, { edit: f.to("ready") }) },
  )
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
    ready: f.schema(z.object({ id: z.string().min(1) })),
  })
  const seen: unknown[] = []
  const outputs: unknown[] = []
  const app = f.actor(model, { onOutput: (output) => outputs.push(output) })
  app.subscribe((state) => seen.push(state))
  const initial = app.get()
  const controls = app.view.send
  expect(controls.publish!("").status).toBe("refused")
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
    loaded: f.schema(foreign),
    created: f.schema(z.number().transform((time) => new Date(time))),
  })
  expect(at(accepted(model.next.load({ id: "1" })))).toEqual({ state: "loaded", data: { id: "1" } })
  expect(accepted(model.next.create(1234)).data.getTime()).toBe(1234)
})

test("a schema transform can change a retained input and replace its request", () => {
  const search = f.machine("idle", {
    idle: { search: "busy" },
    busy: f.on(
      f.schema(
        z
          .object({ query: z.object({ city: z.string() }), progress: z.number() })
          .transform(({ query, progress }) => ({
            query: { city: progress ? "Lyon" : query.city },
            progress,
          })),
      ),
      {
        tick: f.stay(({ query, progress }) => ({ query, progress: progress + 1 })),
        lookup: f.task({ input: "query", done: "idle", fail: "idle" }),
      },
    ),
  })
  const sim = simulate(search)
  sim.send("search", { query: { city: "Paris" }, progress: 0 })
  const first = sim.job("lookup")
  sim.send("tick")
  expect(first.resolve()).toBe(false)
  expect(sim.job("lookup").input).toEqual({ city: "Lyon" })
})
