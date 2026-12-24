import { match } from "./matching.js"
import type { session } from "./actor.js"
import type { MachineView } from "./binding.js"
import type { ChildRef } from "./child.js"
import type { Machine } from "./machine.js"
import type { Moment, Call, Cursor } from "./send.js"
import { invalid, toEvent, type Event, type Snapshot } from "./model.js"

export const observers = Symbol()

const idle: Call["tasks"] = Object.freeze({})
const define = Object.defineProperty
// Leave raw steps, shared stop signals and user data untouched.
export function receipt<T extends object>(step: T) {
  return define({ ...step }, "match", { value: match })
}

type Send = Moment & { cursor: Cursor }
// Only the original send can start a wait. A clone carries neither its cursor nor its methods.
export const cursors = new WeakMap<object, Cursor>()
export function sent(step: object, mail: Send) {
  const tasks = mail.request?.tasks ?? idle
  // Only allocate the aggregate promise if requested. Cache it for React's use().
  let settled: Promise<Record<string, unknown>> | undefined
  const result = define(define(receipt(step), "tasks", { value: tasks }), "settled", {
    get: () =>
      (settled ??= Promise.all(
        Object.entries(tasks).map(async ([name, task]) => [name, await task]),
      ).then(Object.fromEntries)),
  })
  cursors.set(result, mail.cursor)
  return result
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
