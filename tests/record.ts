import type { Model, Tagged, Transition } from "../src/index.js"
import { tagged } from "../src/model.js"

// Record the actor's actual reducer inputs, including replies, for replay assertions.
export function record<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T extends Model<S, E, O, R>,
>(model: T & Model<S, E, O, R>, observe: (entry: Transition<S, E, O, R>) => void): T {
  return {
    ...model,
    attempt(
      source: Parameters<Model<S, E, O, R>["attempt"]>[0],
      input: Parameters<Model<S, E, O, R>["attempt"]>[1],
    ) {
      const step = model.attempt(source, input)
      observe({ prev: tagged<S>(source), event: tagged<E>(input), step })
      return step
    },
  }
}
