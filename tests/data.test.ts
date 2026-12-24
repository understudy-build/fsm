import { expect, expectTypeOf, onTestFinished, test } from "vitest"
import { z } from "zod"

import { watch } from "../src/activities.js"
import * as f from "../src/index.js"
import { simulate } from "../src/verify.js"
import { accepted, at } from "./record.js"

const cents = f.schema(z.string().regex(/^\d+$/).transform(Number))

test("a declared schema still parses the result of a bound service", async () => {
  const model = f.machine("idle", {
    idle: { price: "pricing" },
    pricing: { read: f.run(async () => "0042", { done: "priced", fail: "idle" }) },
    priced: cents,
  })
  expectTypeOf<f.DataOf<typeof model, "priced">>().toEqualTypeOf<number>()
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  expect(await app.view.send.price!().tasks.read).toEqual({ status: "done", value: "0042" })
  expect(app.get()).toEqual({ state: "priced", data: 42 })
})

const quote = f.machine("idle", {
  idle: { price: "pricing" },
  pricing: f.on(f.data<string>, {
    lookup: f.task({ done: "priced", fail: "failed" }),
    cancel: "idle",
  }),
  priced: cents,
  failed: f.schema(
    z.unknown().transform((cause) => (cause instanceof Error ? cause.message : "Unavailable")),
  ),
})

test("the caller receives the service result while the state holds its parsed value", async () => {
  const app = f.actor(quote, { tasks: { lookup: async () => "0042" } })
  onTestFinished(() => app.stop())
  const reply = await app.view.send.price!("coffee").tasks.lookup
  expect(reply).toEqual({ status: "done", value: "0042" })
  if (reply.status !== "done") throw new Error(reply.status)
  expectTypeOf(reply.value).toEqualTypeOf<string>()
  expect(app.get()).toEqual({ state: "priced", data: 42 })

  const entered = accepted(quote.next.price("coffee").next["lookup.done"](reply.value))
  expectTypeOf(entered.data).toEqualTypeOf<number>()
  expect(at(entered)).toEqual(app.get())
  const run = simulate(quote)
  run.send("price", "coffee")
  run.job("lookup").resolve(reply.value)
  expect(run.get()).toEqual(app.get())
  expect(simulate(quote, run.trace).get()).toEqual(app.get())
})

test("a rejected task sends the original error to the failure schema", async () => {
  const offline = new Error("Offline")
  const app = f.actor(quote, {
    tasks: {
      lookup: async () => {
        throw offline
      },
    },
  })
  onTestFinished(() => app.stop())
  const reply = await app.view.send.price!("coffee").tasks.lookup
  if (reply.status !== "failed") throw new Error(reply.status)
  expect(reply.error).toBe(offline)
  expect(app.get()).toEqual({ state: "failed", data: "Offline" })
})

test("a bad service value fails validation after the task succeeds and preserves the visit", async () => {
  const issues: unknown[] = []
  const app = f.actor(quote, {
    tasks: { lookup: async () => "free" },
    onError: (cause) => issues.push(cause),
  })
  onTestFinished(() => app.stop())
  const step = app.view.send.price!("coffee")
  const cancel = app.view.send.cancel!
  expect(await step.tasks.lookup).toEqual({ status: "done", value: "free" })
  expect(issues).toEqual([expect.any(f.ValidationError)])
  expect(app.get()).toEqual({ state: "pricing", data: "coffee" })
  expect(cancel().status).toBe("accepted")
})

test("a match arm forwards the whole result or maps it with the source data", () => {
  type Stock = { type: "available"; count: number } | { type: "delayed"; days: number }
  const stock = f.machine("idle", {
    idle: { check: "checking" },
    checking: f.on(f.data<{ product: string }>, {
      lookup: f.task(f.data<Stock>, {
        by: "type",
        match: {
          available: f.to("ready"),
          delayed: f.to("waiting", ({ product }, result) => {
            expectTypeOf(product).toEqualTypeOf<string>()
            expectTypeOf(result.days).toEqualTypeOf<number>()
            return { product, days: result.days }
          }),
        },
        fail: "idle",
      }),
    }),
    ready: f.schema(
      z.object({ type: z.literal("available"), count: z.number() }).transform(({ count }) => count),
    ),
    waiting: f.data<{ product: string; days: number }>,
  })

  const check = stock.next.check({ product: "coffee" })
  expect(at(accepted(check.next["lookup.done"]({ type: "available", count: 0 })))).toEqual({
    state: "ready",
    data: 0,
  })
  expect(at(check.next["lookup.done"]({ type: "delayed", days: 2 }))).toEqual({
    state: "waiting",
    data: { product: "coffee", days: 2 },
  })
})

test("a watch can replace parsed data on every reading without restarting its visit", () => {
  const meter = f.machine("off", {
    off: { start: "live" },
    live: f.on(cents, {
      readings: watch<string>()({ each: f.stay() }),
      stop: "off",
    }),
  })
  const run = simulate(meter)
  run.send("start", "0004")
  const readings = run.watch("readings")
  expect(readings.input).toBe(4)
  readings.push("0025")
  expect(run.get()).toEqual({ state: "live", data: 25 })
  readings.push("0000")
  expect(run.get()).toEqual({ state: "live", data: 0 })
})

test("the selected task arm sees one consistent tag even if reading it changes the result", () => {
  type Reply = { kind: "retry" } | { kind: "accept" }
  const machine = f.machine("waiting", {
    waiting: {
      check: f.task(f.data<Reply>, {
        by: "kind",
        match: { retry: "again", accept: "done" },
        fail: "again",
      }),
    },
    again: f.discard,
    done: {},
  })
  let reads = 0
  const result = {
    get kind(): "retry" | "accept" {
      return ++reads === 1 ? "accept" : "retry"
    },
  }
  expect(machine.next["check.done"](result).state).toBe("done")
  expect(reads).toBe(1)
})

test("a malformed data declaration is rejected when attaching events", () => {
  expect(() => f.on({} as never, { done: "closed" })).toThrow("on(data<T>, events)")
  expect(() => f.on(f.data<string>, null as never)).toThrow("on(data<T>, events)")
})

test("labels and failures only supply data to declared destinations", () => {
  const model = f.machine("waiting", {
    waiting: {
      listen: f.task(f.data<"stop" | "save">, {
        match: { stop: "idle", save: "saved" },
        fail: "idle",
      }),
    },
    idle: {},
    saved: f.data<"save">,
  })
  expect(at(model.next["listen.done"]("stop"))).toEqual({ state: "idle" })
  expect(at(model.next["listen.fail"](new Error("offline")))).toEqual({ state: "idle" })
  expect(at(model.next["listen.done"]("save"))).toEqual({ state: "saved", data: "save" })
})

test("returns gives a handler the resolved data type without running the function", () => {
  let calls = 0
  const read = async (id: number) => {
    calls++
    return { id }
  }
  const model = f.machine("idle", {
    idle: { restore: "ready" },
    ready: f.on(f.returns(read), {
      increment: f.stay(({ id }) => {
        expectTypeOf(id).toEqualTypeOf<number>()
        return { id: id + 1 }
      }),
    }),
  })
  expect(calls).toBe(0)
  expect(at(model.next.restore({ id: 1 }).next.increment())).toEqual({
    state: "ready",
    data: { id: 2 },
  })
})
