import type { Local } from "./activity.js"
import type { DataType, Marker } from "./data.js"
import type { Discard } from "./discard.js"
import { shape } from "./edge.js"
import { invalid } from "./model.js"

export type StateRow<S, I = never> = {
  readonly [shape]: { data: S; input: I }
}
export type State<S, I = never> = StateRow<S, I> | DataType<S, I>

/** Attach transitions and work to a data declaration. No string names are reserved. */
export function on<S, I, const R extends Local<S>, D>(
  type: (DataType<S, I> | Discard) & D,
  events: R,
): R & (D extends Discard ? Discard : StateRow<S, I>)
export function on(type: Marker<unknown> | Discard, events: object): unknown {
  if (!type?.[shape] || !events || typeof events !== "object" || Array.isArray(events))
    invalid("Expected on(data<T>, events), on(discard, events) or on(schema(validator), events)")
  return { ...events, [shape]: type[shape] }
}
