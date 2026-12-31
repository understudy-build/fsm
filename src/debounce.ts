import type { Choice, Outcome } from "./activity.js"
import type { Timer } from "./after.js"
import type { Late } from "./edge.js"
import { delay } from "./timer.js"

/** Restart on every accepted public input. Private replies leave the delay alone. */
export function debounce<S, const C extends Choice<S, void>>(ms: number, next: C): Timer<C, S>
export function debounce<T>(...late: Late): () => T
export function debounce(ms: number, next: Outcome): unknown {
  return delay(next, { key: undefined, debounce: true, ms })
}
