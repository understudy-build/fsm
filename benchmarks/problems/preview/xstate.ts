import { createActor, enqueueActions, fromCallback, setup } from "xstate"

import type { Preview, Services } from "./spec.js"

type Reply = { type: "ready"; revision: number } | { type: "crash"; revision: number }

export function create({ serve }: Services): Preview {
  const preview = setup({
    types: {
      context: {} as {
        last: number
        current: number | null
        building: readonly number[]
        crashed: number | null
      },
      events: {} as { type: "build" } | Reply,
    },
    actors: {
      process: fromCallback<{ type: "none" }, number>(({ input: revision, sendBack }) => {
        const process = new AbortController()
        serve(revision, {
          signal: process.signal,
          ready: () => sendBack({ type: "ready", revision } satisfies Reply),
        }).catch(() => sendBack({ type: "crash", revision } satisfies Reply))
        return () => process.abort()
      }),
    },
  }).createMachine({
    context: { last: 0, current: null, building: [], crashed: null },
    on: {
      build: {
        actions: enqueueActions(({ context, enqueue }) => {
          const revision = context.last + 1
          enqueue.assign({
            last: revision,
            building: [...context.building, revision],
            crashed: null,
          })
          enqueue.spawnChild("process", { id: `revision ${revision}`, input: revision })
        }),
      },
      ready: {
        guard: ({ context, event }) => context.building.includes(event.revision),
        actions: enqueueActions(({ context, event, enqueue }) => {
          const replaced = context.building.filter((revision) => revision < event.revision)
          if (context.current !== null) replaced.push(context.current)
          enqueue.assign({
            current: event.revision,
            building: context.building.filter((revision) => revision > event.revision),
          })
          for (const revision of replaced) enqueue.stopChild(`revision ${revision}`)
        }),
      },
      crash: {
        actions: enqueueActions(({ context, event: { revision }, enqueue }) => {
          enqueue.assign({
            current: context.current === revision ? null : context.current,
            building: context.building.filter((other) => other !== revision),
            crashed: revision,
          })
          enqueue.stopChild(`revision ${revision}`)
        }),
      },
    },
  })

  const app = createActor(preview).start()
  return {
    build: () => app.send({ type: "build" }),
    see() {
      const { current, building, crashed } = app.getSnapshot().context
      return { current, building, crashed }
    },
    stop: () => void app.stop(),
  }
}
