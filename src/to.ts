import type { Mapper, Mapped, Late } from "./edge.js"

export type Route<S, E, K extends string | null, D> = {
  readonly to: K
  readonly map: (data: S, payload: E) => D
}

/** A route without a mapper stores the event's payload, so the event takes its type from the state. */
export type Direct<K extends string | null> = { readonly to: K; readonly map?: undefined }

/** Enter a state, which starts a new visit even from the same state. A mapper computes its data. */
export function to<const K extends string>(target: K): Direct<K>
export function to<const K extends string, S, E, const D, F>(
  target: K,
  map: Mapper<S, E, D> & F,
): Mapped<F, S, E, K, D>
export function to<T>(...late: Late): () => T
export function to(target: string, map?: unknown): unknown {
  return { to: target, map }
}
