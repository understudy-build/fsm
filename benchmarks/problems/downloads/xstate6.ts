import { createActor, createCallbackLogic, setup, types, type ActorRefFrom } from "xstate6"

import type { Services, Shelf } from "./spec.js"

export function create({ open }: Services): Shelf {
  const fetch = createCallbackLogic<{ type: "none" }, { id: string; from: number }>(
    ({ input, sendBack }) => {
      const request = new AbortController()
      open(input, {
        signal: request.signal,
        push: (bytes) => sendBack({ type: "chunk", bytes }),
      }).then(
        () => sendBack({ type: "finish" }),
        () => sendBack({ type: "fail" }),
      )
      return () => request.abort()
    },
  )
  const transfer = setup({
    schemas: {
      context: types<{ id: string; bytes: number }>(),
      input: types<{ id: string }>(),
      events: {
        chunk: types<{ bytes: number }>(),
        finish: types<{}>(),
        fail: types<{}>(),
        pause: types<{}>(),
        resume: types<{}>(),
      },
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
          chunk: ({ context, event }) => ({ context: { bytes: context.bytes + event.bytes } }),
          finish: { target: "done" },
          fail: { target: "failed" },
          pause: { target: "paused" },
        },
      },
      paused: { on: { resume: { target: "running" } } },
      failed: { on: { resume: { target: "running" } } },
      done: {},
    },
  })
  const shelf = setup({
    schemas: {
      context: types<{ transfers: Record<string, ActorRefFrom<typeof transfer>> }>(),
      events: { add: types<{ id: string }>(), remove: types<{ id: string }>() },
    },
    actors: { transfer },
  }).createMachine({
    context: { transfers: {} },
    on: {
      add: ({ context: { transfers }, event: { id } }, enq) => {
        if (id in transfers) return
        return {
          context: { transfers: { ...transfers, [id]: enq.spawn("transfer", { input: { id } }) } },
        }
      },
      remove: ({ context, event }, enq) => {
        const { [event.id]: row, ...transfers } = context.transfers
        enq.stop(row)
        return { context: { transfers } }
      },
    },
  })

  const app = createActor(shelf).start()
  const transfers = () => app.getSnapshot().context.transfers
  return {
    add: (id) => app.trigger.add({ id }),
    remove: (id) => app.trigger.remove({ id }),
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
