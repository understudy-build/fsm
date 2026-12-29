import type { Home, Plan } from "./activity.js"
import type { Key } from "./actor.js"
import { invalid, trail, type Path, type Snapshot } from "./model.js"

export function validKey(key: unknown): key is Key {
  return (
    typeof key === "string" ||
    typeof key === "bigint" ||
    (typeof key === "number" && Number.isFinite(key))
  )
}

/** The `items` of a plan that runs once per key. */
export function perKey(keys: (data: unknown) => Iterable<Key>) {
  return (data: unknown) => {
    const ids: Key[] = []
    for (const id of keys(data)) {
      if (!validKey(id)) invalid("Work keys must be strings, finite numbers or bigints")
      // A map holds -0 as 0, and a service must see the same.
      ids.push(id === 0 ? 0 : id)
    }
    return ids
  }
}

/**
 * What a committed state runs, by declaration and key. An entry is one run of a job or one visit of
 * a child. A commit that keeps it keeps the same object, so its identity says who may still reply.
 */
export type Runs<P, T> = Map<P, Map<unknown, T>>

/**
 * How a snapshot of a region came to be: the step that made it, and the snapshot before. A restore
 * and a pure step read it to tell which work of the region goes on.
 */
export const origins = new WeakMap<
  Snapshot,
  { readonly from: unknown; readonly step: Selection<never, never>["step"] }
>()

type Selection<P, T> = {
  /** A saved position enters nothing, unless an automatic rule leaves it at once. */
  readonly step: Path & Snapshot & { readonly kind?: string }
  readonly previous?: Runs<P, T> | undefined
  /** A caller sent the event, which restarts a debounce. */
  readonly input?: boolean | undefined
  /** A child reached its exit. It keeps what a group still shares and starts nothing. */
  readonly closing?: boolean | undefined
  /** Make what starts. `kept` tells whether the visit that owns the plan survived the step. */
  readonly open: (start: { readonly plan: P; readonly key: unknown; readonly kept: boolean }) => T
}

/** Whether a group owns the plan and has this state too. */
export function keeps({ group, from }: Home, state: string) {
  return group && from.has(state)
}

/** Decide what stays and what starts, before anything stops. Guards and keys can throw here. */
export function select<P extends Exclude<Plan, { kind: "parallel" }>, T>(
  plans: readonly P[],
  { step, previous, input, closing, open }: Selection<P, T>,
): Runs<P, T> {
  const { state, data } = step
  const path = step[trail]?.path
  const next: Runs<P, T> = new Map()
  for (const plan of plans) {
    if (!plan.from.has(state)) continue
    // Only a group visited throughout an automatic path can keep its work across an entry.
    const inside = plan.group && !path?.some(({ from }) => !plan.from.has(from))
    const kept = (step.kind !== "enter" || inside) && !(input && plan.debounce)
    const prior = kept ? previous?.get(plan) : undefined
    if (closing) {
      if (prior && inside) next.set(plan, prior)
    } else if (!plan.when || plan.when(data)) {
      const keys = plan.items?.(data) ?? [plan.key?.(data)]
      // Most commits keep the only run of a plan. They keep its map too, so nothing compares runs.
      if (!plan.items && prior?.has(keys[0])) next.set(plan, prior)
      else
        next.set(
          plan,
          new Map(keys.map((key) => [key, prior?.get(key) ?? open({ plan, key, kept })])),
        )
    }
  }
  return next
}
