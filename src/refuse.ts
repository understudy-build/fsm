import { decision } from "./edge.js"

export type Refusal<R> = {
  readonly [decision]: () => { status: "refused"; reason: R }
  readonly reason: R
}

/** Refuse a handled event, retaining the domain reason for UI, logs and tests. */
export function refuse<const R>(reason: R): Refusal<R> {
  return { [decision]: () => ({ status: "refused", reason }), reason }
}
