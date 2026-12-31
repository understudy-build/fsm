import type { Mapper, Mapped, Late } from "./edge.js"
import type { Direct } from "./to.js"

/** Replace the current state's data without leaving its visit. */
export function stay(): Direct<null>
export function stay<S, E, const D, F>(map: Mapper<S, E, D> & F): Mapped<F, S, E, null, D>
export function stay<T>(...late: Late): () => T
export function stay(map?: unknown): unknown {
  return { to: null, map }
}
