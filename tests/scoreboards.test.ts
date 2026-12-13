import { test, expect } from "vitest"
import { on, keyed, actor, machine, stay, type Cases } from "../src/index.js"
import { virtualClock } from "../src/verify.js"
import { dashboard, liveScores } from "../examples/scoreboards.js"

// Conventional baseline using the original actor's shared scope, a registry and identity checks.
function manualScores(follow: Parameters<typeof liveScores>[0]) {
  const close = new Map<string, () => void>()
  let refresh: (() => void) | undefined
  return actor(dashboard, {
    onStep: () => refresh?.(),
    work: on({
      live(_, { get, send }) {
        refresh = () => {
          const keys = new Set(get().games)
          for (const [id, stop] of close)
            if (!keys.has(id)) {
              close.delete(id)
              stop()
            }
          for (const game of keys)
            if (!close.has(game)) {
              const end = () => unsubscribe()
              close.set(game, end)
              const unsubscribe = follow(game, (points) => {
                if (close.get(game) === end) send({ _tag: "score", game, points })
              })
            }
        }
        refresh()
        return () => {
          refresh = undefined
          const stops = [...close.values()]
          close.clear()
          for (const stop of stops) stop()
        }
      },
    }),
  })
}

type Stream = { game: string; score: (points: number) => void; closed: number }
function feed() {
  const streams: Stream[] = []
  return {
    streams,
    follow(game: string, score: (points: number) => void) {
      const stream = { game, score, closed: 0 }
      streams.push(stream)
      return () => {
        stream.closed++
      }
    },
  }
}

for (const build of [manualScores, liveScores]) {
  test(
    build.name + " / keep A, replace B, ignore old B and close exactly the live subscriptions",
    () => {
      const { streams, follow } = feed()
      const view = build(follow).start()
      const [a, b] = streams
      a!.score(2)
      view.send({ _tag: "show", games: ["C", "A", "A"] })
      expect(streams.map((s) => [s.game, s.closed])).toEqual([
        ["A", 0],
        ["B", 1],
        ["C", 0],
      ])
      b!.score(4)
      expect(view.get().scores).toEqual(new Map([["A", 2]]))
      view.send({ _tag: "show", games: ["A", "B"] })
      streams[3]!.score(8)
      b!.score(1)
      expect(view.get().scores).toEqual(
        new Map([
          ["A", 2],
          ["B", 8],
        ]),
      )
      view.stop()
      expect(streams.map((s) => s.closed)).toEqual([1, 1, 1, 1])
    },
  )
}

test("a reply queued before a removal cannot reach the replacement, even in one drain", () => {
  const { streams, follow } = feed()
  const view = actor(dashboard, {
    each: keyed({
      keys: (s) => s.games,
      run(game, { send }) {
        return follow(game, (points) => send({ _tag: "score", game, points }))
      },
    }),
    onStep: ({ event }) => {
      if (event._tag === "show" && event.games[0] === "B") {
        view.send({ _tag: "show", games: [] })
        view.send({ _tag: "show", games: ["A"] })
        streams[0]!.score(4)
      }
    },
  }).start()
  view.send({ _tag: "show", games: ["B", "A"] })
  expect(view.get().scores.size).toBe(0)
  expect(streams.map((s) => s.game)).toEqual(["A", "B", "A"])
  streams[2]!.score(6)
  expect(view.get().scores.get("A")).toBe(6)
  view.stop()
})

test("pausing closes every member, cancels delays and permits fresh work on restart", () => {
  const clock = virtualClock()
  const view = actor(dashboard, {
    clock,
    each: keyed({
      keys: (s) => s.games,
      run(game, { after }) {
        after(50, { _tag: "score", game, points: 3 })
      },
    }),
  })
  const leave = view.subscribe(() => {})
  expect(clock.pending).toBe(2)
  clock.advance(40)
  view.send({ _tag: "show", games: ["B", "C"] })
  clock.advance(10)
  expect(view.get().scores).toEqual(new Map([["B", 3]]))
  leave()
  expect(clock.pending).toBe(0)
  view.start()
  clock.advance(50)
  expect(view.get().scores).toEqual(
    new Map([
      ["B", 3],
      ["C", 3],
    ]),
  )
  view.stop()
})

test("a synchronous member may remove a sibling before startup, and a late cleanup runs once", async () => {
  const close = Promise.withResolvers<() => void>()
  const started: string[] = []
  let closed = 0
  const view = actor(dashboard, {
    each: keyed({
      keys: (s) => s.games,
      run(game, { send }) {
        started.push(game)
        send({ _tag: "show", games: [] })
        return close.promise
      },
    }),
  }).start()
  expect(started).toEqual(["A"])
  close.resolve(() => {
    closed++
  })
  await close.promise
  expect(closed).toBe(1)
  view.stop()
  expect(closed).toBe(1)
})

test("selector faults are atomic and settled keys stay spent", () => {
  const table = machine<{
    state: Cases<{ live: { ids: number[]; received: number[] } }>
    event: Cases<{ set: { ids: number[] }; received: { id: number } }>
  }>()({
    initial: { _tag: "live", ids: [1], received: [] },
    internal: ["received"],
    states: {
      live: {
        set: stay(({ received }, { ids }) => ({ ids, received })),
        received: stay(({ ids, received }, { id }) => ({ ids, received: [...received, id] })),
      },
    },
  })
  const a = actor(table, {
    each: keyed({ keys: (s) => s.ids, run: (id) => ({ _tag: "received" as const, id }) }),
  }).start()
  expect(() => a.send({ _tag: "set", ids: [2, NaN] })).toThrow(/Work keys/)
  expect(a.get()).toEqual({ _tag: "live", ids: [1], received: [1] })
  a.send({ _tag: "set", ids: [1, 1, 2] })
  expect(a.get().received).toEqual([1, 2])
  a.stop()
})

test("a failing sibling selector cannot orphan a live subscription during rollback", () => {
  const { streams, follow } = feed()
  const board = actor(dashboard, {
    work: on({
      live: {
        key: ({ games }) => {
          if (games.includes("bad")) throw new Error("malformed game")
          return "valid"
        },
        run: () => {},
      },
    }),
    each: keyed({
      keys: (s) => s.games,
      run(game, { send }) {
        return follow(game, (points) => send({ _tag: "score", game, points }))
      },
    }),
  }).start()
  expect(() => board.send({ _tag: "show", games: ["bad"] })).toThrow("malformed game")
  streams[0]!.score(4)
  expect(streams.map((s) => s.game)).toEqual(["A", "B"])
  expect(board.get().scores.get("A")).toBe(4)
  board.stop()
})
