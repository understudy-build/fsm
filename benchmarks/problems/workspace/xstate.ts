import { assign, createActor, enqueueActions, fromCallback, setup } from "xstate"

import { xstateClock } from "../xstate-clock.js"
import { limit, type Services, type Workspace } from "./spec.js"

type Answer = { type: "answer"; id: string; closed: boolean }

export function create({ clock, close, kill }: Services): Workspace {
  const workspace = setup({
    types: {
      context: {} as { windows: readonly string[]; asked: readonly string[] },
      events: {} as { type: "open"; id: string } | { type: "quit" } | { type: "refuse" } | Answer,
    },
    actors: {
      ask: fromCallback<{ type: "none" }, string>(({ input: id, sendBack }) => {
        const request = new AbortController()
        const answer = (closed: boolean) =>
          sendBack({ type: "answer", id, closed } satisfies Answer)
        close(id, request.signal).then(answer, () => answer(false))
        return () => request.abort()
      }),
    },
    guards: { empty: ({ context }) => context.windows.length === 0 },
    delays: { limit },
  }).createMachine({
    context: { windows: [], asked: [] },
    initial: "running",
    on: {
      // Answers count in every state, so a window can close after the quit is abandoned.
      answer: {
        actions: enqueueActions(({ context, event: { id, closed }, enqueue }) => {
          const without = (ids: readonly string[]) => ids.filter((other) => other !== id)
          enqueue.assign({
            asked: without(context.asked),
            windows: closed ? without(context.windows) : context.windows,
          })
          enqueue.stopChild(id)
          if (!closed) enqueue.raise({ type: "refuse" })
        }),
      },
    },
    states: {
      running: {
        on: {
          open: {
            guard: ({ context, event }) => !context.windows.includes(event.id),
            actions: assign({ windows: ({ context, event }) => [...context.windows, event.id] }),
          },
          quit: {
            target: "quitting",
            actions: enqueueActions(({ context: { windows, asked }, enqueue }) => {
              for (const id of windows)
                if (!asked.includes(id)) enqueue.spawnChild("ask", { id, input: id })
              enqueue.assign({ asked: windows })
            }),
          },
        },
      },
      quitting: {
        always: { guard: "empty", target: "exited" },
        on: { refuse: "running" },
        after: {
          limit: {
            target: "exited",
            actions: enqueueActions(({ context: { windows, asked }, enqueue }) => {
              for (const id of asked) enqueue.stopChild(id)
              for (const id of windows) enqueue(() => kill(id))
              enqueue.assign({ windows: [], asked: [] })
            }),
          },
        },
      },
      exited: {},
    },
  })

  const app = createActor(workspace, { clock: xstateClock(clock) }).start()
  return {
    open: (id) => app.send({ type: "open", id }),
    quit: () => app.send({ type: "quit" }),
    see() {
      const { value, context } = app.getSnapshot()
      return { state: value, windows: context.windows }
    },
    stop: () => void app.stop(),
  }
}
