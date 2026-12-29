import * as f from "@understudy-build/fsm"
import { watch, type BatchFailure, type Item } from "@understudy-build/fsm/activities"
import { group } from "@understudy-build/fsm/compose"
import { emit, when } from "@understudy-build/fsm/workflow"

import { limit, type Services, type Workspace } from "./spec.js"

type Desk = { windows: readonly string[]; asked: readonly string[]; refused: boolean }
const desk = f.data<Desk>
const without = (ids: readonly string[], id: string) => ids.filter((other) => other !== id)

const workspace = f.machine(
  { state: "running", data: { windows: [], asked: [], refused: false } },
  {
    open: group(
      {
        running: f.on(desk, {
          open: f.stay((current, id: string) =>
            current.windows.includes(id)
              ? f.refuse("open")
              : { ...current, windows: [...current.windows, id] },
          ),
          quit: f.to("quitting", ({ windows }) => ({ windows, asked: windows, refused: false })),
        }),
        quitting: f.on(desk, {
          empty: when(({ windows }) => windows.length === 0, "exited"),
          abandon: when(
            ({ refused }) => refused,
            f.to("running", (current) => current),
          ),
          limit: f.after(
            limit,
            f.to("exited", ({ windows }) => emit(undefined, { kill: windows })),
          ),
        }),
      },
      {
        // Shared, so a window keeps answering after the quit is abandoned.
        close: watch<boolean>()("asked", {
          each: f.stay(
            ({ windows, asked, refused }: Desk, { id, value }: Item<string, boolean>) => ({
              windows: value ? without(windows, id) : windows,
              asked: without(asked, id),
              refused: refused || !value,
            }),
          ),
          fail: f.stay(({ windows, asked }: Desk, { id }: BatchFailure<string>) => ({
            windows,
            asked: without(asked, id),
            refused: true,
          })),
        }),
      },
    ),
    exited: {},
  },
)

export function create({ clock, close, kill }: Services): Workspace {
  const app = f.actor(workspace, {
    clock,
    onOutput: ({ kill: windows }) => windows.forEach(kill),
    watch: {
      close: (id, { signal, push, fail }) => void close(id, signal).then(push, fail),
    },
  })
  return {
    open: (id) => void app.attempt("open", id),
    quit: () => void app.attempt("quit"),
    see() {
      const { state, data } = app.get()
      return { state, windows: data?.windows ?? [] }
    },
    stop: () => app.stop(),
  }
}
