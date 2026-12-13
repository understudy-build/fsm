import type { Plan } from "./activity.js"
import { bind, tagged, type Edge, type Step, type Tagged } from "./model.js"

const ignored = Object.freeze({ _tag: "ignored" } as const)
export const noOutputs = Object.freeze([])

export type Dispatch = (state: Tagged, event: Tagged) => Step<Tagged, Tagged, unknown>

type Graph = {
  initial: Tagged
  edges: Edge<Tagged, Tagged>[]
  internal: readonly string[]
  plans: Plan[]
}

export function assemble(
  rows: Map<string, Map<string, Dispatch>>,
  { initial, edges, internal, plans }: Graph,
) {
  function attempt(source: Tagged | string, input: Tagged | string): Step<Tagged, Tagged, unknown> {
    const state = tagged<Tagged>(source)
    const event = tagged<Tagged>(input)
    const row = rows.get(state._tag)
    if (!row) throw new TypeError(`Unknown source state "${state._tag}"`)
    return row.get(event._tag)?.(state, event) ?? ignored
  }
  function next(state: Tagged): ReturnType<typeof bind> {
    return bind(rows.get(state._tag)!.keys(), (event) => {
      const step = attempt(state, event)
      if (step._tag !== "accepted") return step
      return {
        ...step,
        get next() {
          return next(step.state)
        },
      }
    })
  }
  return Object.freeze({
    initial,
    get next() {
      return next(initial)
    },
    internal: Object.freeze(internal),
    plans: Object.freeze(plans),
    states: Object.freeze([...rows.keys()]),
    edges: Object.freeze(edges),
    attempt,
    step(source: Tagged | string, input: Tagged | string) {
      const step = attempt(source, input)
      if (step._tag === "ignored") {
        const from = tagged<Tagged>(source)._tag
        const event = tagged<Tagged>(input)._tag
        throw new TypeError(`"${from}" cannot handle "${event}". Use attempt for dynamic dispatch.`)
      }
      return step
    },
    can: (state: Tagged | string, event: Tagged | string) => attempt(state, event)._tag === "accepted",
  })
}
