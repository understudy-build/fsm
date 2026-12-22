import type { session } from "./actor.js"
import type { MachineView } from "./binding.js"
import type { ChildRef } from "./child.js"
import type { Machine } from "./machine.js"
import type { Sending } from "./send.js"
import { invalid, toEvent, type Event, type Snapshot } from "./model.js"

export const observers = Symbol()

class Itself {
  constructor(step: object) {
    return step
  }
}
/**
 * Link a step to the message behind it, so `waitFor` can follow the step. A private field adds
 * nothing to a logged or compared step, and costs a send no time, unlike a hidden property.
 */
export class Trail extends Itself {
  #sent: Sending
  constructor(step: object, sent: Sending) {
    super(step)
    this.#sent = sent
  }
  static of(step: object) {
    return #sent in step && step.#sent
  }
}

/** The handle of an actor or a child. Its session refuses every call once it closes. */
export function expose<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  app: ReturnType<typeof session<S, E, O, R, T, I, P>>,
) {
  type Public = Exclude<E, { type: P }>
  const { internal, enqueue, get, view, subscribe, children } = app
  const self: ChildRef<S, Public, T, O, R> = {
    get,
    get view() {
      return view() as unknown as MachineView<S, Public, T>
    },
    subscribe,
    children,
    get [observers]() {
      return app[observers]
    },
    can(input: Public | string, data?: unknown) {
      const event = toEvent<E>(input, data)
      return (
        !!app[observers] &&
        !internal.has(event.type) &&
        (model as { can: (state: S, event: E) => boolean }).can(get(), event)
      )
    },
    attempt(input: Public | string, data?: unknown) {
      const event = toEvent(input, data)
      if (internal.has(event.type)) invalid(`Internal event "${event.type}"`)
      return enqueue({ event })
    },
  }
  return self
}
