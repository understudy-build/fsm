import { expect, expectTypeOf, test } from "vitest"

import { checkout } from "../examples/quote.js"
import { actor, type EventOf } from "../src/index.js"
import { replay, virtualClock } from "../src/verify.js"
import { waitFor } from "../src/workflow.js"
import { record } from "./record.js"

function order() {
  const carrier = Promise.withResolvers<number>()
  const settled = Promise.withResolvers<void>()
  const clock = virtualClock()
  const signals: AbortSignal[] = []
  const trace: EventOf<typeof checkout>[] = []
  const desk = actor(
    record(checkout, ({ event }) => {
      trace.push(event)
      if (event.type === "quote.fail") settled.resolve()
    }),
    {
      clock,
      tasks: {
        quote(_, { signal }) {
          signals.push(signal)
          return carrier.promise
        },
      },
    },
  )
  return { carrier, desk, clock, trace, signals, settled: settled.promise }
}

test("a free quote beats the deadline and the recorded delivery replays without a carrier", async () => {
  const { carrier, desk, clock, trace } = order()
  expectTypeOf<EventOf<typeof desk>["type"]>().toEqualTypeOf<"checkout">()
  expect(desk.can("checkout")).toBe(false)
  expect(Object.keys(desk.view.send)).toEqual([])
  clock.advance(1900)
  carrier.resolve(0)
  expect(await waitFor(desk, "priced")).toEqual({ state: "priced", data: { price: 0 } })
  expect(clock.pending).toBe(0)
  clock.advance(200)
  desk.view.send.checkout!()
  expect(desk.get()).toEqual({ state: "charged", data: { price: 0 } })
  expect(replay(checkout, trace).at(-1)?.step).toMatchObject({ ...desk.get() })
  desk.stop()
})

test("an expired deadline aborts the request and a late quote cannot change the charge", async () => {
  const { carrier, desk, clock, trace, signals } = order()
  clock.advance(2000)
  expect(signals[0]?.aborted).toBe(true)
  desk.attempt("checkout")
  carrier.resolve(8)
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(desk.get()).toEqual({ state: "charged", data: { price: 12 } })
  expect(trace.map((e) => e.type)).toEqual(["deadline.after", "checkout"])
  desk.stop()
})

test("a rejected request leaves the original deadline running without contacting the carrier twice", async () => {
  const { carrier, desk, clock, signals, settled } = order()
  clock.advance(1999)
  carrier.reject(new Error("offline"))
  await settled
  expect(desk.can("checkout")).toBe(false)
  clock.advance(1)
  expect(desk.get()).toEqual({ state: "priced", data: { price: 12 } })
  expect(signals).toHaveLength(1)
  desk.stop()
})

test("only the deadline and the carrier can settle their own outcomes", () => {
  // @ts-expect-error a caller in plain JavaScript still has to supply the request
  expect(() => actor(checkout)).toThrow('Missing task for "quote"')
  const clock = virtualClock()
  const desk = actor(checkout, {
    clock,
    tasks: { quote: () => new Promise<number>(() => {}) },
  })
  // @ts-expect-error a task result is not a public event
  expect(() => desk.attempt("quote.done", { value: 8 })).toThrow(/Internal event/)
  // @ts-expect-error a timer is not a public event
  expect(() => desk.attempt("deadline.after")).toThrow(/Internal event/)
  expect(desk.get().state).toBe("waiting")
  clock.advance(2000)
  expect(desk.get()).toEqual({ state: "priced", data: { price: 12 } })
  desk.stop()
})
