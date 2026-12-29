import type { Plan } from "./activity.js"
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
    const ids = new Set<Key>()
    for (const id of keys(data)) {
      if (!validKey(id)) invalid("Work keys must be strings, finite numbers or bigints")
      ids.add(id)
    }
    return ids
  }
}

/**
 * What a committed state runs, by declaration and key. An entry is one run of a job or one visit of
 * a child. A commit that keeps it keeps the same object, so its identity says who may still reply.
 */
export type Runs<P, T> = Map<P, Map<unknown, T>>

type Change<P, T> = {
  readonly step: Path & Snapshot & { readonly kind?: string }
  readonly previous?: Runs<P, T> | undefined
  /** The step starts at a saved visit, so only an automatic rule can have left it. */
  readonly restored?: boolean | undefined
  /** A caller sent the event, which restarts a debounce. */
  readonly input?: boolean | undefined
  /** A child reached its exit. It keeps what a group still shares and starts nothing. */
  readonly closing?: boolean | undefined
}

/** Decide what stays and what starts, before anything stops. Guards and keys can throw here. */
export function select<P extends Exclude<Plan, { kind: "parallel" }>, T extends { key: unknown }>(
  plans: readonly P[],
  { step, previous, restored, input, closing }: Change<P, T>,
  /** `kept` tells whether the visit that owns the plan survived the step. */
  open: (plan: P, key: unknown, kept: boolean) => T,
): Runs<P, T> {
  const { state, data } = step
  const path = step[trail]?.path
  const stay = restored ? !path?.some(({ kind }) => kind === "enter") : step.kind === "stay"
  const next: Runs<P, T> = new Map()
  for (const plan of plans) {
    if (!plan.from.has(state)) continue
    // Only a group visited throughout an automatic path can keep its work across an entry.
    const inside = plan.keeps(state) && !path?.some(({ from }) => !plan.keeps(from))
    const kept = (stay || inside) && !(input && plan.debounce)
    const prior = kept ? previous?.get(plan) : undefined
    if (closing) {
      if (prior && inside) next.set(plan, prior)
    } else if (!plan.when || plan.when(data)) {
      const runs = new Map<unknown, T>()
      for (const key of plan.items(data)) {
        const run =
          prior?.get(key) ??
          (plan.same && [...(prior?.values() ?? [])].find((run) => plan.same!(run.key, key))) ??
          open(plan, key, kept)
        runs.set(run.key, run)
      }
      next.set(plan, runs)
    }
  }
  return next
}
