import type { Event, Model, Snapshot, Transition } from "../src/index.js"
import { snapshot, toEvent } from "../src/model.js"

/** The committed state that a step, view or position carries, without its other fields. */
export function at<S extends Snapshot>(source: S) {
  return snapshot<Snapshot>(source) as Committed<S>
}
type Committed<S> = S extends Snapshot ? Pick<S, Extract<keyof S, keyof Snapshot>> : never

// Record the actor's actual reducer inputs, including replies, for replay assertions.
export function record<S extends Snapshot, E extends Event, O, R, T extends Model<S, E, O, R>>(
  model: T & Model<S, E, O, R>,
  observe: (entry: Transition<S, E, O, R>) => void,
): T {
  return {
    ...model,
    attempt(
      source: Parameters<Model<S, E, O, R>["attempt"]>[0],
      input: Parameters<Model<S, E, O, R>["attempt"]>[1],
    ) {
      const step = model.attempt(source, input)
      observe({ prev: snapshot<S>(source), event: toEvent<E>(input), step })
      return step
    },
  }
}
