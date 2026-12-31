import { decision, type Context, deliver } from "./edge.js"
import type { Accepted, Snapshot } from "./model.js"

export type Emission<D, O> = {
  readonly [decision]: (
    enter: <T>(data: unknown, outputs: readonly T[]) => Accepted<Snapshot, T>,
  ) => Accepted<Snapshot, O>
  readonly data: D
  readonly outputs: readonly O[]
}

function send<O>(this: Accepted<Snapshot, O>, { output, current, notify }: Context<O>) {
  for (const item of this.outputs) {
    if (!current()) break
    if (!output) throw new TypeError("Missing output handler")
    notify(output, item)
  }
}

/** Attach outputs, in order, to an accepted transition. */
export function emit<const D, const O extends readonly [unknown, ...unknown[]]>(
  data: D,
  ...outputs: O
): Emission<D, O[number]> {
  return {
    data,
    outputs,
    [decision](enter) {
      // Only emit imports the delivery loop.
      return Object.defineProperty(enter(data, outputs), deliver, { value: send })
    },
  }
}
