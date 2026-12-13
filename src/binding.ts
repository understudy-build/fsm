import { session, type Actions, type Actor, type Key, type Options } from "./actor.js"
import type { TaskStates } from "./activity.js"
import type { Machine } from "./machine.js"
import type { Readable, Tagged } from "./model.js"
import type { Groups } from "./work.js"

type Available<S extends Tagged, E extends Tagged, T> = {
  [K in S["_tag"]]: Actions<S, E, K, T[K & keyof T]> &
    Partial<Record<Exclude<E["_tag"], keyof Actions<S, E, K, T[K & keyof T]>>, never>>
}[S["_tag"]]

// Materialize just the public rows before declaration emit. Otherwise an exported hook
// leaks computed [task] and [after] keys from a different module (TS4058).
type PublicRows<T, E extends Tagged> = {
  [K in keyof T]: { [J in keyof T[K] as J extends E["_tag"] ? J : never]: T[K][J] }
}
export type PublicView<S extends Tagged, E extends Tagged, T> =
  PublicRows<T, E> extends infer Rows ? View<S, E, Rows> : never
export type View<S extends Tagged, E extends Tagged, T> = {
  readonly state: S
  readonly actions: Available<S, E, T>
}

/** Component props for the state and public methods of a machine. */
export type ViewOf<M> =
  M extends Machine<infer S, infer E, infer _O, infer _R, infer T, infer _I, infer P>
    ? PublicView<S, Exclude<E, { _tag: P }>, T>
    : never

export type MachineArgs<O, T, Settings> = [O | TaskStates<T>] extends [never]
  ? [options?: Settings]
  : [options: Settings]

export type ActorArgs<S extends Tagged, E extends Tagged, T, O extends Tagged, R, A> =
  | [app: Actor<S, E, T, O, R>]
  | [app: Readable<S>, select: (state: S) => A]

export type Source<V> = {
  readonly get: () => V
  readonly subscribe: (notify: () => void) => () => void
}

/** Repeated reads of one immutable state must return the same selection, even if it allocates. */
export function projection<S extends Tagged, A>(select: (state: S) => A) {
  let previous: S | undefined
  let value: A
  return (state: S) => {
    if (state !== previous) {
      value = select(state)
      previous = state
    }
    return value
  }
}

/** Read the state and methods for the same visit, including a restart with unchanged state. */
export function observe<S extends Tagged, E extends Tagged, T>(
  app: Pick<Actor<S, E, T, never, never>, "get" | "at" | "subscribe">,
): Source<PublicView<S, E, T>> {
  let previous: View<S, E, T> | undefined
  return {
    subscribe: app.subscribe,
    get() {
      const state = app.get()
      // The tag comes from this actor synchronously, so exactly this row is available.
      const actions = app.at(state._tag) as Available<S, E, T>
      if (previous?.state !== state || previous.actions !== actions) previous = { state, actions }
      return previous as PublicView<S, E, T>
    },
  }
}

/** A component owns a single subscription. Disposing it revokes even a finishing task. */
export function own<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
  const G extends Groups<S>,
  const K extends Key,
>(
  model: Machine<S, E, O, R, T, I, P>,
  options: Options<S, E, O, R, T, G, K> | undefined,
): Source<PublicView<S, Exclude<E, { _tag: P }>, T>> {
  const app = session(model, { opts: options })
  return {
    get: observe(app).get,
    subscribe(notify) {
      app.subscribe(notify)
      return app.stop
    },
  }
}

/** Catch both changes between setup and mount and synchronous replies from the first worker. */
export function connect<V>(source: Source<V>, write: (value: V) => void) {
  const update = () => write(source.get())
  const dispose = source.subscribe(update)
  try {
    update()
    return dispose
  } catch (error) {
    dispose()
    throw error
  }
}
