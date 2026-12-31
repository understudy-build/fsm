import type { MachineView } from "./binding.js"
import type { ChildRef } from "./child.js"
import type { Checked, Omitted } from "./children.js"
import type { Deliver, Send, Ways } from "./direct.js"
import type { Machine } from "./machine.js"
import type { Event, Named, Readable, Receiver, Snapshot, Step, VetoOf } from "./model.js"
import { expose } from "./ref.js"
import type { Sent } from "./send.js"
import { type queued, type stale, type Options, session } from "./session.js"
import type { RequiredEvents, Strict } from "./transition.js"

export type Key = string | number | bigint

// The event is the cheapest parameter to measure. The modifiers spare the compiler the rest.
export type Actions<
  out S extends Snapshot,
  E extends Event,
  in out K extends string,
  in out Row,
  in out T = {},
> = {
  readonly [J in RequiredEvents<Row> & E["type"]]: Send<
    T,
    Row[J],
    Named<E, J>,
    Sent<
      S,
      T,
      K,
      Row[J],
      Strict<S, K, Row[J], T> | VetoOf<Named<E, J>> | typeof queued | typeof stale
    >,
    K
  >
}

declare const measured: unique symbol
// Measuring any parameter but the output compares the whole view. The optional member is always empty.
// It only marks that measurement as unreliable, so that handles with different arguments are still
// compared member by member.
/** A borrowed actor can receive events but only its owner controls its lifetime. */
export interface ActorRef<out S extends Snapshot, in out E extends Event, in out T, O, out R>
  extends Readable<S>, Receiver<E> {
  readonly [measured]?: { readonly [K in keyof O & ""]?: unknown }
  /** The current state with its sends. A send of an older state returns stale. */
  readonly view: MachineView<S, E, T>
  /** Deliver a message from outside, such as a socket or a queue. Use view.send for known events. */
  readonly attempt: Deliver<E, Ways<T>, Step<S, O, R> | typeof queued | typeof stale>
  readonly can: Deliver<E, Ways<T>, boolean>
}

export interface Actor<
  out S extends Snapshot,
  in out E extends Event,
  in out T,
  O,
  out R,
> extends ChildRef<S, E, T, O, R> {
  /** End the actor: cancel work, drop subscriptions and pending events. The last state survives. */
  readonly stop: () => void
}

export type ActorOf<M> =
  M extends Machine<infer S, infer E, infer O, infer R, infer T, infer _I, infer P>
    ? Actor<S, Exclude<E, { type: P }>, T, O, R>
    : never

type Run = {
  /** Run work only while someone subscribes. By default work runs from creation until stop. */
  readonly run?: "observed" | undefined
}

/** An actor owns a live state and its work, which starts before this call returns. */
export function actor<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  I,
  P extends E["type"],
  const C extends object = never,
>(
  model: Machine<S, E, O, R, T, I, P>,
  options: Checked<C, S, T, O, Options<S, E, O, T> & Run, "run">,
): Actor<S, Exclude<E, { type: P }>, T, O, R>
export function actor<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  I,
  P extends E["type"],
  A extends readonly unknown[],
>(
  model: Machine<S, E, O, R, T, I, P>,
  ...options: Omitted<A, T, O, Options<S, E, O, T>>
): Actor<S, Exclude<E, { type: P }>, T, O, R>
export function actor<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  opts?: Options<S, E, O, T> & Run,
): Actor<S, Exclude<E, { type: P }>, T, O, R> {
  const app = session(model, { opts })
  if (opts?.run !== "observed") app.start()
  // The handle and this method outlive the session object, so they must not hold it.
  const { close } = app
  return Object.assign(expose(model, app), {
    stop() {
      close()?.()
    },
  })
}

export { FeedbackLoop } from "./session.js"
export type { Clock } from "./work.js"
export type { Followed } from "./send.js"
export type { ViewOf } from "./binding.js"
export type { View, ViewMethods } from "./view.js"
