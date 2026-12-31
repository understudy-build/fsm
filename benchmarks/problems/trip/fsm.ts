import * as f from "@understudy-build/fsm"

import { kinds, type Kind, type Services, type Trip } from "./spec.js"

type Plan = {
  pending: readonly Kind[]
  held: readonly string[]
  /** References whose release failed. */
  stuck: readonly string[]
  lost: boolean
}
const plan = f.data<Plan>
const keep = (current: Plan) => current
const book = f.to("booking", () => ({ pending: kinds, held: [], stuck: [], lost: false }))
const cancel = f.to("cancelling", keep)

const trip = f.machine("idle", {
  idle: { book },
  active: f.group(
    {
      booking: f.on(plan, {
        cancel,
        lost: f.when(({ lost }) => lost, cancel),
        complete: f.when(({ pending }) => pending.length === 0, f.to("booked", keep)),
      }),
      booked: f.on(plan, { cancel }),
      cancelling: f.on(plan, {
        retry: f.stay((current) => ({ ...current, stuck: [] })),
        gone: f.when(({ pending, held }) => pending.length + held.length === 0, "cancelled"),
        release: f.watch<void>()(
          ({ held, stuck }: Plan) => held.filter((reference) => !stuck.includes(reference)),
          {
            each: f.stay((current, { id }) => ({
              ...current,
              held: current.held.filter((reference) => reference !== id),
            })),
            fail: f.stay((current, { id }) => ({ ...current, stuck: [...current.stuck, id] })),
          },
        ),
      }),
    },
    {
      // Shared, because a provider can accept after the trip was cancelled.
      reserve: f.watch<string>()("pending", {
        each: f.stay((current: Plan, { id, value }: f.Item<Kind, string>) => ({
          ...current,
          pending: current.pending.filter((kind) => kind !== id),
          held: [...current.held, value],
        })),
        fail: f.stay((current: Plan, { id }: f.BatchFailure<Kind>) => ({
          ...current,
          pending: current.pending.filter((kind) => kind !== id),
          lost: true,
        })),
      }),
    },
  ),
  cancelled: { book },
})

export function create({ reserve, release }: Services): Trip {
  const app = f.actor(trip, {
    watch: {
      reserve: (kind, { signal, push, fail }) => void reserve(kind, signal).then(push, fail),
      release: (reference, { push, fail }) => void release(reference).then(push, fail),
    },
  })
  return {
    book: () => void app.attempt("book"),
    cancel: () => void app.attempt("cancel"),
    retry: () => void app.attempt("retry"),
    see() {
      const { state, data } = app.get()
      return { state, held: [...(data?.held ?? [])].sort() }
    },
    stop: () => app.stop(),
  }
}
