import type { Choice, Outcome } from "./activity.js"
import type { Late } from "./edge.js"
import type { expand } from "./graph.js"
import { delay } from "./timer.js"

export interface Timer<C, S = never> {
  readonly [expand]: (context: never) => void
  readonly source?: (state: S) => void
  readonly kind: "timer"
  readonly next: C
}

/** Start a deadline on entry. Leaving the state cancels it. */
export function after<S, const C extends Choice<S, void>>(
  ms: number,
  target:
    | C
    | {
        readonly when?: (data: S) => boolean
        readonly key?: (data: S) => unknown
        readonly next: C
      },
): Timer<C, S>
export function after<T>(...late: Late): () => T
export function after(
  ms: number,
  options:
    | Outcome
    | {
        when?: (data: unknown) => boolean
        key?: (data: unknown) => unknown
        next: Outcome
      },
): unknown {
  const keyed = options && typeof options === "object" && "next" in options
  return delay(keyed ? options.next : options, {
    key: keyed ? options.key : undefined,
    when: keyed ? options.when : undefined,
    ms,
  })
}
