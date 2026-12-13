import { expect, expectTypeOf, test } from "vitest"
import { across, waitFor, actor, type EventOf } from "../src/index.js"
import { replay, virtualClock } from "../src/verify.js"
import { checkout } from "../examples/quote.js"

function order() {
  const carrier = Promise.withResolvers<number>()
  const settled = Promise.withResolvers<void>()
  const clock = virtualClock()
  const signals: AbortSignal[] = []
  const trace: EventOf<typeof checkout>[] = []
  const desk = actor(checkout, {
    clock,
    tasks: {
      quote(_, { signal }) {
        signals.push(signal)
        return carrier.promise
      },
    },
    onStep({ event }) {
      trace.push(event)
      if (event._tag === "quote.fail") settled.resolve()
    },
  }).start()
  return { carrier, desk, clock, trace, signals, settled: settled.promise }
}

test("a free quote beats the deadline and the recorded delivery replays without a carrier", async () => {
  const { carrier, desk, clock, trace } = order()
  expectTypeOf<EventOf<typeof desk>>().toEqualTypeOf<{ readonly _tag: "checkout" }>()
  expect(desk.can("checkout")).toBe(false)
  expect(Object.keys(desk.at("waiting")!)).toEqual([])
  clock.advance(1900)
  carrier.resolve(0)
  expect(await waitFor(desk, "priced")).toEqual({ _tag: "priced", price: 0 })
  expect(clock.pending).toBe(0)
  clock.advance(200)
  desk.at("priced")!.checkout()
  expect(desk.get()).toEqual({ _tag: "charged", price: 0 })
  expect(replay(checkout, trace).at(-1)?.step).toMatchObject({ state: desk.get() })
  desk.stop()
})

test("an expired deadline aborts the request and a late quote cannot change the charge", async () => {
  const { carrier, desk, clock, trace, signals } = order()
  clock.advance(2000)
  expect(signals[0]?.aborted).toBe(true)
  desk.send("checkout")
  carrier.resolve(8)
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(desk.get()).toEqual({ _tag: "charged", price: 12 })
  expect(trace.map((e) => e._tag)).toEqual(["deadline.after", "checkout"])
  desk.stop()
})

test("a rejected request leaves the original deadline running without contacting the carrier twice", async () => {
  const { carrier, desk, clock, signals, settled } = order()
  clock.advance(1999)
  carrier.reject(new Error("offline"))
  await settled
  expect(desk.can("checkout")).toBe(false)
  clock.advance(1)
  expect(desk.get()).toEqual({ _tag: "priced", price: 12 })
  expect(signals).toHaveLength(1)
  desk.stop()
})

test("only the deadline and the carrier can settle their own outcomes", () => {
  // @ts-expect-error a caller in plain JavaScript still has to supply the request
  expect(() => actor(checkout)).toThrow('Missing task for "quote"')
  const clock = virtualClock()
  const errors: unknown[] = []
  const desk = actor(checkout, {
    clock,
    tasks: { quote: () => new Promise<number>(() => {}) },
    watch: across([
      {
        from: ["waiting"],
        run(_, { send }) {
          // @ts-expect-error other workers cannot deliver a task result
          send({ _tag: "quote.done", value: 8 })
        },
      },
    ]),
    onError: (error) => errors.push(error),
  }).start()
  expect(errors).toEqual([new TypeError('"quote.done" belongs to another activity')])
  // @ts-expect-error a timer is not a public event
  expect(() => desk.send("deadline.after")).toThrow(/Internal event/)
  expect(desk.get()._tag).toBe("waiting")
  clock.advance(2000)
  expect(desk.get()).toEqual({ _tag: "priced", price: 12 })
  desk.stop()
})
