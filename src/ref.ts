import type { session } from "./actor.js"
import type { MachineView } from "./binding.js"
import type { ChildRef } from "./child.js"
import type { Machine } from "./machine.js"
import { match } from "./matching.js"
import { invalid, toEvent, type Event, type Snapshot } from "./model.js"
import type { Moment, Cursor } from "./send.js"

export const observers = Symbol()

// Every send makes these three properties. Sharing the descriptors halves what one costs.
const define = Object.defineProperty
const matcher = { value: match }
const noTasks = { value: Object.freeze({}) }
let none: Promise<Record<string, unknown>> | undefined
const noOutcomes = { get: () => (none ??= Promise.resolve({})) }

// Leave raw steps, shared stop signals and user data untouched.
export function receipt<T extends object>(step: T) {
  return define({ ...step }, "match", matcher)
}

// Only the original send can start a wait, so a clone must not carry its cursor. A constructor that
// returns an object lets a subclass add a private field to it, which is faster than a WeakMap.
const Plain = function (object: object) {
  return object
} as unknown as new (object: object) => object
class Marked extends Plain {
  #cursor: Cursor
  constructor(object: object, cursor: Cursor) {
    super(object)
    this.#cursor = cursor
  }
  static read(object: object) {
    return #cursor in object ? object.#cursor : undefined
  }
}
export const cursorOf = Marked.read

type Send = Moment & { cursor: Cursor }
export function sent(step: object, { cursor, request }: Send) {
  // Only allocate the aggregate promise if requested. Cache it for React's use().
  let settled: Promise<Record<string, unknown>> | undefined
  const result = define(
    define(receipt(step), "tasks", request ? { value: request.tasks } : noTasks),
    "settled",
    request
      ? {
          get: () =>
            (settled ??= Promise.all(
              Object.entries(request.tasks).map(async ([name, task]) => [name, await task]),
            ).then(Object.fromEntries)),
        }
      : noOutcomes,
  )
  return new Marked(result, cursor) as unknown as typeof result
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
