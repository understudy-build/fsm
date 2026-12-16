import { expect, test } from "vitest"
import * as f from "../src/index.js"
import { simulate } from "../src/verify.js"

const rooms = f.machine("idle", {
  idle: { book: "open" },
  open: f.state<{ room: string; receipt?: string }>().pick(["room", "receipt"])({
    close: "idle",
    move: f.stay((_, { room }: { room: string }) => ({ room })),
    reserve: f.resource<string>()({
      input: "room",
      done: f.stay(({ room }, receipt) => ({ room, receipt })),
      fail: "failed",
    }),
  }),
  failed: {},
})
const book = { _tag: "book", room: "A" } as const
test("an owner releases its receipt once, including a late acquisition after exit", () => {
  const sim = simulate(rooms)
  sim.send(book)
  const old = sim.job("reserve")
  sim.send("close")
  expect(old.signal.aborted).toBe(true)
  sim.send(book)
  expect(old.resolve("old")).toBe(true)
  expect(sim.job("reserve.release").input).toBe("old")
  sim.job("reserve.release").resolve()
  expect(sim.get()).toEqual({ _tag: "open", room: "A" })
  sim.job("reserve").resolve("current")
  expect(sim.get()).toEqual({ _tag: "open", room: "A", receipt: "current" })
  sim.send("close")
  expect(sim.job("reserve.release").input).toBe("current")
  sim.job("reserve.release").resolve()
  expect(simulate(rooms, sim.trace).pending).toHaveLength(0)
})
test("a failed release after stop reports its receipt and supports a single retry per failure", async () => {
  const late = Promise.withResolvers<string>()
  const failed = Promise.withResolvers<unknown>()
  const released = Promise.withResolvers<void>()
  const attempts: string[] = []
  const app = f
    .actor(rooms, {
      tasks: {
        reserve: () => late.promise,
        "reserve.release": async (receipt, { signal }) => {
          signal.throwIfAborted()
          attempts.push(receipt)
          if (attempts.length === 1) throw Error("offline")
          released.resolve()
        },
      },
      onError: failed.resolve,
    })
    .start()
  app.attempt(book)
  app.stop()
  late.resolve("hotel")
  const issue = await failed.promise
  if (!(issue instanceof f.ReleaseFailed)) throw issue
  expect(issue.name).toBe("ReleaseFailed")
  expect(issue.receipt).toBe("hotel")
  expect(issue.cause).toEqual(Error("offline"))
  issue.retry()
  issue.retry()
  await released.promise
  expect(attempts).toEqual(["hotel", "hotel"])
})

test("a new key and a pause each release exactly the receipt they own", () => {
  const sim = simulate(rooms)
  sim.send(book)
  sim.job("reserve").resolve("r1")
  sim.send({ _tag: "move", room: "B" })
  const old = sim.job("reserve.release")
  expect(old.input).toBe("r1")
  expect(sim.job("reserve").input).toBe("B")
  sim.job("reserve").resolve("r2")
  sim.pause()
  const current = sim.job("reserve.release")
  expect(current.input).toBe("r2")
  expect(current.signal.aborted).toBe(false)
  current.resolve()
  old.resolve()
  expect(sim.pending).toHaveLength(0)
  sim.resume()
  expect(sim.job("reserve").input).toBe("B")
  sim.job("reserve").resolve("r3")
  expect(sim.get()).toEqual({ _tag: "open", room: "B", receipt: "r3" })
  sim.stop()
  expect(sim.job("reserve.release").input).toBe("r3")
  sim.job("reserve.release").resolve()
  expect(simulate(rooms, sim.trace).pending).toHaveLength(0)
})
