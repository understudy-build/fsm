import type { ChildRef } from "./child.js"
import type { Machine } from "./machine.js"
import { match } from "./matching.js"
import { invalid, toEvent, type Event, type Snapshot } from "./model.js"
import type { Moment, Cursor } from "./send.js"
import type { session } from "./session.js"

export const observers = Symbol()
const current = Symbol()
// A getter of its own would cost every actor two functions, and V8 the fast layout of the object.
const viewer = {
  configurable: true,
  enumerable: true,
  get(this: { readonly [current]: () => unknown }) {
    return this[current]()
  },
}

// A function passes through a reactive proxy as it is. An object would come back wrapped.
const cursorKey = Symbol()
type Receipt = { readonly tasks: object; readonly [cursorKey]: () => Cursor }

const noTasks = Object.freeze({})
// Defining a property costs more than the rest of a send, so receipts inherit all that they share.
// Naming Object as the constructor keeps them strictly equal to plain records in a test.
class Outcome {
  get ["constructor"]() {
    return Object
  }
  constructor(step: object) {
    Object.assign(this, step)
  }
  match(arms: Parameters<typeof match>[0]) {
    return match.call(this as never, arms)
  }
}
class Sent extends Outcome {
  override get ["constructor"]() {
    return Object
  }
  get tasks(): object {
    return noTasks
  }
  // Only allocate the aggregate promise if requested. Cache it for React's use().
  get settled() {
    return ((this as unknown as Receipt)[cursorKey]().settled ??= Promise.all(
      Object.entries(this.tasks).map(async ([name, task]) => [name, await task]),
    ).then(Object.fromEntries))
  }
}

// Leave raw steps, shared stop signals and user data untouched.
export function receipt<T extends object>(step: T) {
  return new Outcome(step) as T
}

/** Only the original send can start a wait. A copy leaves its hidden cursor behind. */
export function cursorOf(step: object): Cursor | undefined {
  return (step as Partial<Receipt>)[cursorKey]?.()
}

type Send = Moment & { cursor: Cursor }
export function sent(step: object, { cursor, request }: Send) {
  const result = Object.defineProperty(new Sent(step), cursorKey, { value: () => cursor })
  return request ? Object.defineProperty(result, "tasks", { value: request.tasks }) : result
}

/** The handle of an actor or a child. Its session refuses every call once it closes. */
export function expose<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  app: ReturnType<typeof session<S, E, O, R, T, I, P>>,
) {
  type Public = Exclude<E, { type: P }>
  const { internal, enqueue, get, view, subscribe, children, [observers]: inbox } = app
  const self = {
    get,
    [current]: view,
    subscribe,
    children,
    [observers]: inbox,
    can(input: Public | string, data?: unknown) {
      const event = toEvent<E>(input, data)
      return (
        !!inbox.lifetime &&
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
  return Object.defineProperty(self, "view", viewer) as unknown as ChildRef<S, Public, T, O, R>
}
