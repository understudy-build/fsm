import * as f from "@understudy-build/fsm"
import { watch } from "@understudy-build/fsm/activities"

type Board = {
  games: readonly string[]
  scores: ReadonlyMap<string, number>
}

export const dashboard = f.machine(
  {
    state: "live",
    data: { games: ["A", "B"] as readonly string[], scores: new Map<string, number>() },
  },
  {
    live: f.on(f.data<Board>, {
      show: f.stay(({ scores }, { games }: { games: string[] }) => {
        const keep = new Set(games)
        return {
          games: [...games],
          scores: new Map([...scores].filter(([game]) => keep.has(game))),
        }
      }),
      scores: watch<number>()("games", {
        each: f.stay(({ games, scores }, { id, value }) => ({
          games,
          scores: new Map(scores).set(id, value),
        })),
      }),
    }),
  },
)

type Follow = (game: string, receive: (points: number) => void) => () => void
export function liveScores(follow: Follow) {
  return f.actor(dashboard, {
    watch: {
      scores: (game, { push }) => follow(game, push),
    },
  })
}
