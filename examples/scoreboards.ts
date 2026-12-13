import { actor, machine, stay, type Cases } from "../src/index.js"

type Board = {
  games: readonly string[]
  scores: ReadonlyMap<string, number>
}
type Event = Cases<{ show: { games: string[] }; score: { game: string; points: number } }>

export const dashboard = machine<{ state: Cases<{ live: Board }>; event: Event }>()({
  initial: { _tag: "live", games: ["A", "B"], scores: new Map() },
  internal: ["score"],
  states: {
    live: {
      show: stay(({ scores }, { games }) => {
        const keep = new Set(games)
        return { games: [...games], scores: new Map([...scores].filter(([game]) => keep.has(game))) }
      }),
      score: stay(({ games, scores }, { game, points }) => ({
        games,
        scores: new Map(scores).set(game, points),
      })),
    },
  },
})

type Follow = (game: string, receive: (points: number) => void) => () => void
export function liveScores(follow: Follow) {
  return actor(dashboard, {
    each: {
      keys: ({ games }) => games,
      run(game, { send }) {
        return follow(game, (points) => send({ _tag: "score", game, points }))
      },
    },
  })
}
