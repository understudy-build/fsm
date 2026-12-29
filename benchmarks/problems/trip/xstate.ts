import { createActor, enqueueActions, fromCallback, setup } from "xstate"

import { kinds, type Kind, type Services, type Trip } from "./spec.js"

type Reply =
  | { type: "confirmed"; kind: Kind; reference: string }
  | { type: "rejected"; kind: Kind }
  | { type: "released"; reference: string }
  | { type: "stuck"; reference: string }

export function create({ reserve, release }: Services): Trip {
  const trip = setup({
    types: {
      context: {} as {
        pending: readonly Kind[]
        held: readonly string[]
        stuck: readonly string[]
      },
      events: {} as { type: "book" } | { type: "cancel" } | { type: "retry" } | Reply,
    },
    actors: {
      reserve: fromCallback<{ type: "none" }, Kind>(({ input: kind, sendBack }) => {
        const request = new AbortController()
        reserve(kind, request.signal).then(
          (reference) => sendBack({ type: "confirmed", kind, reference } satisfies Reply),
          () => sendBack({ type: "rejected", kind } satisfies Reply),
        )
        return () => request.abort()
      }),
      release: fromCallback<{ type: "none" }, string>(({ input: reference, sendBack }) => {
        release(reference).then(
          () => sendBack({ type: "released", reference } satisfies Reply),
          () => sendBack({ type: "stuck", reference } satisfies Reply),
        )
      }),
    },
    actions: {
      start: enqueueActions(({ enqueue }) => {
        enqueue.assign({ pending: kinds, held: [], stuck: [] })
        for (const kind of kinds) enqueue.spawnChild("reserve", { id: kind, input: kind })
      }),
      settle: enqueueActions(({ context, event, enqueue }) => {
        if (event.type !== "confirmed" && event.type !== "rejected") return
        enqueue.stopChild(event.kind)
        enqueue.assign({ pending: context.pending.filter((kind) => kind !== event.kind) })
        if (event.type === "confirmed") enqueue.assign({ held: [...context.held, event.reference] })
      }),
      releaseHeld: enqueueActions(({ context, enqueue }) => {
        for (const reference of context.held)
          enqueue.spawnChild("release", { id: reference, input: reference })
      }),
    },
  }).createMachine({
    context: { pending: [], held: [], stuck: [] },
    initial: "idle",
    states: {
      idle: { on: { book: { target: "booking", actions: "start" } } },
      booking: {
        always: { guard: ({ context }) => context.pending.length === 0, target: "booked" },
        on: {
          confirmed: { actions: "settle" },
          rejected: { target: "cancelling", actions: "settle" },
          cancel: "cancelling",
        },
      },
      booked: { on: { cancel: "cancelling" } },
      cancelling: {
        entry: "releaseHeld",
        always: {
          guard: ({ context: { pending, held } }) => pending.length + held.length === 0,
          target: "cancelled",
        },
        on: {
          // A provider can accept after the trip was cancelled.
          confirmed: {
            actions: [
              "settle",
              enqueueActions(({ event: { reference }, enqueue }) => {
                enqueue.spawnChild("release", { id: reference, input: reference })
              }),
            ],
          },
          rejected: { actions: "settle" },
          released: {
            actions: enqueueActions(({ context, event: { reference }, enqueue }) => {
              enqueue.stopChild(reference)
              enqueue.assign({ held: context.held.filter((other) => other !== reference) })
            }),
          },
          stuck: {
            actions: enqueueActions(({ context, event: { reference }, enqueue }) => {
              enqueue.stopChild(reference)
              enqueue.assign({ stuck: [...context.stuck, reference] })
            }),
          },
          retry: {
            actions: enqueueActions(({ context, enqueue }) => {
              for (const reference of context.stuck)
                enqueue.spawnChild("release", { id: reference, input: reference })
              enqueue.assign({ stuck: [] })
            }),
          },
        },
      },
      cancelled: { on: { book: { target: "booking", actions: "start" } } },
    },
  })

  const app = createActor(trip).start()
  return {
    book: () => app.send({ type: "book" }),
    cancel: () => app.send({ type: "cancel" }),
    retry: () => app.send({ type: "retry" }),
    see() {
      const { value, context } = app.getSnapshot()
      return { state: value, held: [...context.held].sort() }
    },
    stop: () => void app.stop(),
  }
}
