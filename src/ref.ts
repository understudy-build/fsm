import type { Actor, session } from "./actor.js"
import type { Machine } from "./machine.js"
import { invalid, tagged, type Input, type Tagged } from "./model.js"

export const observers = Symbol("observers")
export const stale = Object.freeze({ _tag: "stale" } as const)

/** Expose dynamic dispatch only for actor handles. Component sessions need only bound actions. */
export function expose<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
>(model: Machine<S, E, O, R, T, I, P>, app: ReturnType<typeof session<S, E, O, R, T, I, P>>) {
  type Public = Exclude<E, { _tag: P }>
  const { internal, enqueue, start, detach, ...view } = app
  const self: Actor<S, Public, T, O, R> = {
    ...view,
    start() {
      start()
      return self
    },
    stop() {
      detach()?.()
    },
    can(input: Input<Public>) {
      const event = tagged<Public>(input)
      return !internal.has(event._tag) && model.can(view.get(), event)
    },
    attempt(input: Input<Public>) {
      const event = tagged<Public>(input)
      if (internal.has(event._tag)) invalid(`Internal event "${event._tag}"`)
      return enqueue({ event })
    },
  }
  return self
}
