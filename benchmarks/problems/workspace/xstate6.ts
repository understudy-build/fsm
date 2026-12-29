import { createActor, createAsyncLogic, setup, types } from "xstate6"

import { xstateClock } from "../xstate-clock.js"
import { limit, type Services, type Workspace } from "./spec.js"

type Desk = { windows: readonly string[]; asked: readonly string[] }
type Answer = { id: string; closed: boolean }

function settle({ windows, asked }: Desk, { id, closed }: Answer): Desk {
  const without = (ids: readonly string[]) => ids.filter((other) => other !== id)
  return { asked: without(asked), windows: closed ? without(windows) : windows }
}

export function create({ clock, close, kill }: Services): Workspace {
  const workspace = setup({
    schemas: {
      context: types<Desk>(),
      events: { open: types<{ id: string }>(), quit: types<{}>(), answer: types<Answer>() },
    },
    actors: {
      // A child that fails takes its parent down, so a failure is an answer.
      ask: createAsyncLogic<boolean, string>({
        run: ({ input: id, signal }) => close(id, signal).catch(() => false),
      }),
    },
    delays: { limit },
  }).createMachine({
    context: { windows: [], asked: [] },
    initial: "running",
    // Answers count in every state, so a window can close after the quit is abandoned.
    on: { answer: ({ context, event }) => ({ context: settle(context, event) }) },
    states: {
      running: {
        on: {
          open: ({ context: { windows }, event: { id } }) =>
            windows.includes(id) ? undefined : { context: { windows: [...windows, id] } },
          quit: ({ context: { windows, asked } }, enq) => {
            for (const id of windows)
              if (!asked.includes(id))
                enq.subscribeTo(enq.spawn("ask", { id, input: id }), {
                  done: (closed) => ({ type: "answer", id, closed }),
                })
            return { target: "quitting", context: { asked: windows } }
          },
        },
      },
      quitting: {
        always: ({ context }) => (context.windows.length === 0 ? { target: "exited" } : undefined),
        on: {
          answer: ({ context, event }) => ({
            context: settle(context, event),
            ...(!event.closed && { target: "running" }),
          }),
        },
        after: {
          limit: ({ context: { windows, asked }, children }, enq) => {
            for (const id of asked) enq.stop(children[id])
            for (const id of windows) enq(() => kill(id))
            return { target: "exited", context: { windows: [], asked: [] } }
          },
        },
      },
      exited: {},
    },
  })

  const app = createActor(workspace, { clock: xstateClock(clock) }).start()
  return {
    open: (id) => app.trigger.open({ id }),
    quit: () => app.trigger.quit(),
    see() {
      const { value, context } = app.getSnapshot()
      return { state: value, windows: context.windows }
    },
    stop: () => void app.stop(),
  }
}
