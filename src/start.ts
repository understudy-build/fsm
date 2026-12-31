import type { Plan } from "./activity.js"
import { decision } from "./edge.js"
import type { Emission } from "./emit.js"
import { type Snapshot, invalid } from "./model.js"

/** A call that a step starts in the state it leads to. It is a description, so a pure step shows it. */
export type Start = { readonly name: string; readonly input?: unknown }
export type Started<D, C> = Emission<D, never> & { readonly calls: C }

/**
 * Start a call by name or pass inputs as `{ name: input }`. The second argument is the new state data.
 * The actor runs the calls once the step commits.
 */
export function start<const N extends string, const D>(
  call: N,
  data: D,
): Started<D, { readonly [K in N]: undefined }>
export function start<const C extends Readonly<Record<string, unknown>>, const D>(
  calls: C,
  data: D,
): Started<D, C>
export function start(calls: string | Readonly<Record<string, unknown>>, data: unknown): unknown {
  const starts: Start[] =
    typeof calls === "string"
      ? [{ name: calls }]
      : Object.entries(calls).map(([name, input]) => ({ name, input }))
  return {
    data,
    calls,
    outputs: [],
    [decision](enter: (data: unknown) => Snapshot, plans: readonly Plan[]) {
      const step = enter(data)
      for (const { name } of starts)
        if (!plans.some((job) => "asked" in job && job.name === name && job.from.has(step.state)))
          invalid(`"${step.state}" has no call "${name}"`)
      return { ...step, starts }
    },
  }
}
