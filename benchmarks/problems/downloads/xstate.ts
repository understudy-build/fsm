import { assign, createActor, enqueueActions, fromCallback, setup, type ActorRefFrom } from "xstate"

import type { Services, Shelf } from "./spec.js"

type Reply = { type: "chunk"; bytes: number } | { type: "finish" } | { type: "fail" }

export function create({ open }: Services): Shelf {
  const fetch = fromCallback<{ type: "none" }, { id: string; from: number }>(
    ({ input, sendBack }) => {
      const request = new AbortController()
      open(input, {
        signal: request.signal,
        push: (bytes) => sendBack({ type: "chunk", bytes } satisfies Reply),
      }).then(
        () => sendBack({ type: "finish" } satisfies Reply),
        () => sendBack({ type: "fail" } satisfies Reply),
      )
      return () => request.abort()
    },
  )
  const transfer = setup({
    types: {
      context: {} as { id: string; bytes: number },
      input: {} as { id: string },
      events: {} as Reply | { type: "pause" } | { type: "resume" },
    },
    actors: { fetch },
  }).createMachine({
    context: ({ input }) => ({ id: input.id, bytes: 0 }),
    initial: "running",
    states: {
      running: {
        invoke: {
          src: "fetch",
          input: ({ context }) => ({ id: context.id, from: context.bytes }),
        },
        on: {
          chunk: {
            actions: assign({ bytes: ({ context, event }) => context.bytes + event.bytes }),
          },
          finish: "done",
          fail: "failed",
          pause: "paused",
        },
      },
      paused: { on: { resume: "running" } },
      failed: { on: { resume: "running" } },
      done: {},
    },
  })
  const shelf = setup({
    types: {
      context: {} as { transfers: Record<string, ActorRefFrom<typeof transfer>> },
      events: {} as { type: "add"; id: string } | { type: "remove"; id: string },
    },
    actors: { transfer },
  }).createMachine({
    context: { transfers: {} },
    on: {
      add: {
        guard: ({ context, event }) => !(event.id in context.transfers),
        actions: assign({
          transfers: ({ context, event, spawn }) => ({
            ...context.transfers,
            [event.id]: spawn("transfer", { input: { id: event.id } }),
          }),
        }),
      },
      remove: {
        actions: enqueueActions(({ context, event, enqueue }) => {
          const { [event.id]: row, ...transfers } = context.transfers
          if (row) enqueue.stopChild(row)
          enqueue.assign({ transfers })
        }),
      },
    },
  })

  const app = createActor(shelf).start()
  const transfers = () => app.getSnapshot().context.transfers
  return {
    add: (id) => app.send({ type: "add", id }),
    remove: (id) => app.send({ type: "remove", id }),
    pause: (id) => transfers()[id]?.send({ type: "pause" }),
    resume: (id) => transfers()[id]?.send({ type: "resume" }),
    pauseAll: () => Object.values(transfers()).forEach((row) => row.send({ type: "pause" })),
    see: () =>
      Object.fromEntries(
        Object.entries(transfers()).map(([id, row]) => {
          const { value, context } = row.getSnapshot()
          return [id, { status: value, bytes: context.bytes }]
        }),
      ),
    stop: () => void app.stop(),
  }
}
