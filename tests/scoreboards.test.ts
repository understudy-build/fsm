import { test, expect } from "vitest"

import { dashboard, liveScores } from "../examples/scoreboards.js"
import { watch } from "../src/activities.js"
import { actor, machine, on, data, stay } from "../src/index.js"
import { virtualClock } from "../src/verify.js"

// Baseline using a single watch with manual fan-out vs declarative keyed watch.
function manualScores(follow: Parameters<typeof liveScores>[0]) {
  type Board = { games: readonly string[]; scores: ReadonlyMap<string, number> }
  const manual = machine(
    {
      state: "live",
      data: { games: ["A", "B"] as readonly string[], scores: new Map<string, number>() },
    },
    {
      live: on(data<Board>, {
        show: stay(({ scores }, { games }: { games: string[] }) => {
          const keep = new Set(games)
          return {
            games: [...games],
            scores: new Map([...scores].filter(([game]) => keep.has(game))),
          }
        }),
        feed: watch<{ game: string; points: number }>()({
          key: () => 0,
          each: stay(({ games, scores }, { game, points }) => ({
            games,
            scores: new Map(scores).set(game, points),
          })),
        }),
      }),
    },
  )
  const close = new Map<string, () => void>()
  let refresh: (() => void) | undefined
  const app = actor(manual, {
    watch: {
      feed(_, { get, push }) {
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
                if (close.get(game) === end) push({ game, points })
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
    },
  })
  app.subscribe(() => refresh?.())
  return app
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
      const view = build(follow)
      const [a, b] = streams
      a!.score(2)
      view.attempt("show", { games: ["C", "A", "A"] })
      expect(streams.map((s) => [s.game, s.closed])).toEqual([
        ["A", 0],
        ["B", 1],
        ["C", 0],
      ])
      b!.score(4)
      expect(view.get().data.scores).toEqual(new Map([["A", 2]]))
      view.attempt("show", { games: ["A", "B"] })
      streams[3]!.score(8)
      b!.score(1)
      expect(view.get().data.scores).toEqual(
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
    watch: {
      scores: (game, { push }) => follow(game, push),
    },
  })
  view.subscribe((state) => {
    if (state.data.games[0] === "B") {
      view.attempt("show", { games: [] })
      view.attempt("show", { games: ["A"] })
      streams[0]!.score(4)
    }
  })
  view.attempt("show", { games: ["B", "A"] })
  expect(view.get().data.scores.size).toBe(0)
  expect(streams.map((s) => s.game)).toEqual(["A", "B", "A"])
  streams[2]!.score(6)
  expect(view.get().data.scores.get("A")).toBe(6)
  view.stop()
})

test("pausing closes every member, cancels delays and permits fresh work on return", () => {
  const clock = virtualClock()
  const view = actor(dashboard, {
    clock,
    run: "observed",
    watch: {
      scores(_, { after }) {
        after(50, 3)
      },
    },
  })
  const leave = view.subscribe(() => {})
  expect(clock.pending).toBe(2)
  clock.advance(40)
  view.attempt("show", { games: ["B", "C"] })
  clock.advance(10)
  expect(view.get().data.scores).toEqual(new Map([["B", 3]]))
  leave()
  expect(clock.pending).toBe(0)
  view.subscribe(() => {})
  clock.advance(50)
  expect(view.get().data.scores).toEqual(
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
  const clearable = machine(
    { state: "live", data: { games: ["A", "B"] as readonly string[] } },
    {
      live: on(data<{ games: readonly string[] }>, {
        scores: watch()("games", {
          each: stay(() => ({ games: [] })),
        }),
      }),
    },
  )
  const view = actor(clearable, {
    watch: {
      scores(game, { push }) {
        started.push(game)
        push()
        return close.promise
      },
    },
  })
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
  const table = machine(
    { state: "live", data: { ids: [1] as readonly number[], received: [] as readonly number[] } },
    {
      live: on(data<{ ids: readonly number[]; received: readonly number[] }>, {
        set: stay(({ received }, { ids }: { ids: number[] }) => ({ ids, received })),
        feed: watch()("ids", {
          each: stay(({ ids, received }, { id }) => ({ ids, received: [...received, id] })),
        }),
      }),
    },
  )
  const a = actor(table, {
    watch: {
      feed(_, { push }) {
        push()
      },
    },
  })
  expect(() => a.attempt("set", { ids: [2, NaN] })).toThrow(/Work keys/)
  expect(a.get()).toEqual({ state: "live", data: { ids: [1], received: [1] } })
  a.attempt("set", { ids: [1, 1, 2] })
  expect(a.get().data.received).toEqual([1, 2])
  a.stop()
})

test("a failing sibling selector cannot orphan a live subscription during rollback", () => {
  const { streams, follow } = feed()
  type Board = { games: readonly string[]; scores: ReadonlyMap<string, number> }
  const guarded = machine(
    {
      state: "live",
      data: { games: ["A", "B"] as readonly string[], scores: new Map<string, number>() },
    },
    {
      live: on(data<Board>, {
        show: stay(({ scores }, { games }: { games: string[] }) => {
          const keep = new Set(games)
          return { games: [...games], scores: new Map([...scores].filter(([g]) => keep.has(g))) }
        }),
        guard: watch({
          key: ({ games }) => {
            if (games.includes("bad")) throw new Error("malformed game")
            return "valid"
          },
        }),
        scores: watch<number>()("games", {
          each: stay(({ games, scores }, { id, value }) => ({
            games,
            scores: new Map(scores).set(id, value),
          })),
        }),
      }),
    },
  )
  const board = actor(guarded, {
    watch: {
      guard: () => {},
      scores: (game, { push }) => follow(game, push),
    },
  })
  expect(() => board.attempt("show", { games: ["bad"] })).toThrow("malformed game")
  streams[0]!.score(4)
  expect(streams.map((s) => s.game)).toEqual(["A", "B"])
  expect(board.get().data.scores.get("A")).toBe(4)
  board.stop()
})
