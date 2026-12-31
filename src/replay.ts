import {
  type Snapshot,
  type Event,
  type Model,
  type Input,
  type Transition,
  toEvent,
  snapshot,
} from "./model.js"

/** Apply events from the initial state without starting activities or delivering outputs. */
export function replay<S extends Snapshot, E extends Event, O, R>(
  model: Model<S, E, O, R>,
  events: readonly NoInfer<Input<E>>[],
): readonly Transition<S, E, O, R>[] {
  let prev = model.initial
  return events.map((input) => {
    const event = toEvent<E>(input)
    const step = model.attempt(prev, event)
    const record = { prev, event, step }
    if (step.status === "accepted") prev = snapshot<S>(step)
    return record
  })
}
