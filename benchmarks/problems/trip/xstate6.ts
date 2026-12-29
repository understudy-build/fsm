import { createActor, createAsyncLogic, setup, types } from "xstate6"

import { kinds, type Kind, type Services, type Trip } from "./spec.js"

export function create({ reserve, release }: Services): Trip {
  const trip = setup({
    schemas: {
      context: types<{
        pending: readonly Kind[]
        held: readonly string[]
        stuck: readonly string[]
      }>(),
      events: {
        book: types<{}>(),
        cancel: types<{}>(),
        retry: types<{}>(),
        confirmed: types<{ kind: Kind; reference: string }>(),
        rejected: types<{ kind: Kind }>(),
        released: types<{ reference: string }>(),
        stuck: types<{ reference: string }>(),
      },
      internalEvents: { undo: types<{ references: readonly string[] }>() },
    },
    actors: {
      // A child that fails takes its parent down, so a failure is an output.
      reserve: createAsyncLogic<string | null, Kind>({
        run: ({ input: kind, signal }) => reserve(kind, signal).catch(() => null),
      }),
      release: createAsyncLogic<boolean, string>({
        run: ({ input: reference }) =>
          release(reference).then(
            () => true,
            () => false,
          ),
      }),
    },
  }).createMachine({
    context: { pending: [], held: [], stuck: [] },
    initial: "idle",
    states: {
      idle: { on: { book: { target: "booking" } } },
      booking: {
        entry: (_, enq) => {
          for (const kind of kinds)
            enq.subscribeTo(enq.spawn("reserve", { input: kind }), {
              done: (reference) =>
                reference === null
                  ? { type: "rejected", kind }
                  : { type: "confirmed", kind, reference },
            })
          return { context: { pending: kinds, held: [], stuck: [] } }
        },
        always: ({ context }) => (context.pending.length === 0 ? { target: "booked" } : undefined),
        on: {
          confirmed: ({ context: { pending, held }, event }) => ({
            context: {
              pending: pending.filter((kind) => kind !== event.kind),
              held: [...held, event.reference],
            },
          }),
          rejected: ({ context: { pending }, event }) => ({
            target: "cancelling",
            context: { pending: pending.filter((kind) => kind !== event.kind) },
          }),
          cancel: { target: "cancelling" },
        },
      },
      booked: { on: { cancel: { target: "cancelling" } } },
      cancelling: {
        entry: ({ context }, enq) => {
          enq.raise({ type: "undo", references: context.held })
        },
        always: ({ context: { pending, held } }) =>
          pending.length + held.length === 0 ? { target: "cancelled" } : undefined,
        on: {
          undo: ({ event }, enq) => {
            for (const reference of event.references)
              enq.subscribeTo(enq.spawn("release", { input: reference }), {
                done: (released) => ({ type: released ? "released" : "stuck", reference }),
              })
          },
          // A provider can accept after the trip was cancelled.
          confirmed: ({ context: { pending, held }, event: { kind, reference } }, enq) => {
            enq.raise({ type: "undo", references: [reference] })
            return {
              context: {
                pending: pending.filter((other) => other !== kind),
                held: [...held, reference],
              },
            }
          },
          rejected: ({ context: { pending }, event }) => ({
            context: { pending: pending.filter((kind) => kind !== event.kind) },
          }),
          released: ({ context: { held }, event }) => ({
            context: { held: held.filter((reference) => reference !== event.reference) },
          }),
          stuck: ({ context: { stuck }, event }) => ({
            context: { stuck: [...stuck, event.reference] },
          }),
          retry: ({ context: { stuck } }, enq) => {
            enq.raise({ type: "undo", references: stuck })
            return { context: { stuck: [] } }
          },
        },
      },
      cancelled: { on: { book: { target: "booking" } } },
    },
  })

  const app = createActor(trip).start()
  return {
    book: () => app.trigger.book(),
    cancel: () => app.trigger.cancel(),
    retry: () => app.trigger.retry(),
    see() {
      const { value, context } = app.getSnapshot()
      return { state: value, held: [...context.held].sort() }
    },
    stop: () => void app.stop(),
  }
}
