import { expect, it } from "vitest"
import { z } from "zod"

import { resource, watch } from "../src/activities.js"
import { child } from "../src/compose.js"
import * as f from "../src/index.js"
import { persister, tree } from "../src/persist.js"
import { virtualClock } from "../src/verify.js"
import { emit } from "../src/workflow.js"

// A chat room that calls the application in every way a machine can. Each test makes one of those
// calls throw. tests/properties/faults.test.ts does the same for the callbacks of a transition.

type Room = { room: string; heard: number; seat?: string }
const names = [
  "schema",
  "subscriber",
  "output",
  "watch",
  "watch cleanup",
  "acquire",
  "release",
  "child input",
  "timer",
  "read storage",
  "write storage",
] as const
type Name = (typeof names)[number]

class Fault extends Error {}
const flush = () => new Promise((resolve) => setImmediate(resolve))

/** Run a visit to the room, and let call number `at` of `name` throw. */
async function visit({ name, at }: { name?: Name; at?: number } = {}) {
  const counts = new Map<Name, number>()
  const strike = (from: Name) => {
    const count = counts.get(from) ?? 0
    counts.set(from, count + 1)
    if (from === name && count === at) throw new Fault(`${from} ${count}`)
  }
  /** Where the fault came out. */
  const seen: ("caller" | "onError" | "storage")[] = []
  const isFault = (cause: unknown): boolean =>
    cause instanceof Fault || (cause instanceof Error && isFault(cause.cause))
  const attempt = <A>(run: () => A) => {
    try {
      return run()
    } catch (cause) {
      if (!isFault(cause)) throw cause
      seen.push("caller")
      return undefined
    }
  }

  const live = f.schema({
    "~standard": {
      version: 1 as const,
      validate(value: unknown) {
        strike("schema")
        return { value: value as Room }
      },
    },
  })
  const note = f.machine(
    { state: "open", data: { text: "" } },
    {
      open: f.on(f.schema(z.object({ text: z.string() })), {
        type: f.stay((_, text: string) => ({ text })),
      }),
    },
  )
  const model = f.machine("lobby", {
    lobby: { join: f.to("live", (_, room: string) => ({ room, heard: 0 })) },
    live: f.on(live, {
      say: f.stay((data, text: string) => emit(data, { type: "said" as const, text })),
      feed: watch<string>()({
        key: () => 0,
        each: f.stay((data) => ({ ...data, heard: data.heard + 1 })),
      }),
      seat: resource<string>()({
        input: "room",
        done: f.stay((data, seat) => ({ ...data, seat })),
        fail: f.stay((data) => data),
      }),
      note: child(note),
      nap: f.after(100, "lobby"),
      leave: "lobby",
    }),
  })

  const clock = virtualClock()
  const signals: AbortSignal[] = []
  const feeds = new Set<(text: string) => void>()
  const seats = new Set<string>()
  const app = f.actor(model, {
    clock: {
      get now() {
        return clock.now
      },
      schedule(ms, fire) {
        strike("timer")
        return clock.schedule(ms, fire)
      },
    },
    onError: (cause) => {
      if (!isFault(cause)) throw cause
      seen.push("onError")
    },
    onOutput: () => strike("output"),
    watch: {
      feed: (_, { push, signal }) => {
        signals.push(signal)
        strike("watch")
        feeds.add(push)
        return () => {
          feeds.delete(push)
          strike("watch cleanup")
        }
      },
    },
    tasks: {
      seat: (_, { signal }) => {
        signals.push(signal)
        strike("acquire")
        const seat = `seat ${seats.size}`
        seats.add(seat)
        return Promise.resolve(seat)
      },
      "seat.release": async (seat) => {
        seats.delete(seat)
        strike("release")
      },
    },
    children: {
      note: {
        initial: ({ room }) => {
          strike("child input")
          return { state: "open", data: { text: room } }
        },
      },
    },
  })
  const texts: number[] = []
  app.subscribe((state) => {
    strike("subscriber")
    if (state.state === "live") texts.push(state.data.heard)
  })
  const stored = new Map<string, string>()
  const storage = persister(
    {
      getItem: (key) => {
        strike("read storage")
        return stored.get(key) ?? null
      },
      setItem: (key, value) => {
        strike("write storage")
        stored.set(key, value)
      },
    },
    tree(model),
    {
      onError: (failure) => {
        // Every commit without the child that failed to start is one that the store cannot hold.
        if (name === "child input" && failure.status === "invalid") return
        if (!("cause" in failure) || !isFault(failure.cause)) throw failure
        seen.push("storage")
      },
    },
  )
  const detach = storage.attach(app, "room")

  const steps: (() => unknown)[] = [
    () => app.attempt("join", "a"),
    () => app.view.is("live") && app.view.send.say("hello"),
    () => feeds.forEach((push) => push("hi")),
    () => app.attempt("leave"),
    () => app.attempt("join", "b"),
    () => app.view.is("live") && app.view.children.note?.send.type("draft"),
    () => clock.advance(100),
    () => {
      const loaded = storage.load("room")
      if (loaded.status === "storageError") seen.push("storage")
    },
  ]
  for (const step of steps) {
    attempt(step)
    await flush()
  }
  return { app, clock, counts, detach, feeds, seats, seen, signals, texts }
}

it("runs the whole visit when nothing throws", async () => {
  const { app, counts, seen, texts } = await visit()
  expect(seen).toEqual([])
  expect([...counts.keys()].toSorted()).toEqual([...names].toSorted())
  expect(texts).toContain(1)
  expect(app.get().state).toBe("lobby")
  app.stop()
})

it.each(names)(
  "reports a fault in %j once, keeps working and leaves nothing behind",
  async (name) => {
    const { app, counts } = await visit()
    app.stop()
    for (let at = 0; at < counts.get(name)!; at++) {
      const { app, clock, detach, feeds, seats, seen, signals } = await visit({ name, at })
      expect(seen, `call ${at}`).toHaveLength(1)

      if (app.get().state === "live") app.attempt("leave")
      expect(app.attempt("join", "c").status).toBe("accepted")
      await flush()
      expect(app.get()).toMatchObject({ state: "live", data: { room: "c", seat: "seat 0" } })
      expect(feeds.size).toBe(1)
      expect(clock.pending).toBe(1)

      detach()
      app.stop()
      await flush()
      expect(feeds.size).toBe(0)
      expect(seats.size).toBe(0)
      expect(clock.pending).toBe(0)
      expect(signals.every(({ aborted }) => aborted)).toBe(true)
    }
  },
)
