import type { PathOf, LeavesOf } from "./derive.js"
import { session, type Actor, type ActorRef, type Key, type Options } from "./actor.js"
import type { ChildRef, ChildNames, Member, RequiredBindings } from "./child.js"
import type { Declaration } from "./activity.js"
import type { Machine } from "./machine.js"
import type { Readable, Tagged } from "./model.js"
import type { Groups } from "./work.js"

import { lastActions, snapshot, descendants, type View } from "./view.js"

// Export only the public handlers, even when a service shares an event name.
type PublicRows<T, E extends Tagged> = {
  [K in keyof T]: {
    [
      J in keyof T[K] as T[K][J] extends { readonly kind: "when" }
        ? J
        : T[K][J] extends Declaration
          ? never
          : J extends E["_tag"]
            ? J
            : never
    ]: T[K][J]
  }
}
export type PublicView<S extends Tagged, E extends Tagged, T> = MachineView<S, E, T, {}>
/** Component props for the state and public methods of a machine. */
export type ViewOf<M, K extends PathOf<M> = PathOf<M>> =
  M extends Machine<infer S, infer E, infer _O, infer _R, infer T, infer _I, infer P>
    ? Extract<PublicView<S, Exclude<E, { _tag: P }>, T>, { state: { _tag: LeavesOf<M, K> } }>
    : never

export type { Installed } from "./work.js"
type Worker<J> = J extends { readonly run: infer Run } ? Run : J
type Named<J, F, K = never> = J extends {
  readonly as: infer Name extends string
  get: (...args: never[]) => infer A
}
  ? A extends ChildRef<infer S, infer E, infer T, infer _O, infer _R>
    ? {
        name: Name
        from: F
        view: [K] extends [never] ? PublicView<S, E, T> : ReadonlyMap<K, PublicView<S, E, T>>
      }
    : never
  : never
type Watched<W> = W extends { from: readonly (infer F)[] } ? Named<Worker<W>, F> : never
type Children<T, C> =
  | {
      [N in ChildNames<T>]: {
        name: N
        from: { [K in keyof T & string]: N extends ChildNames<Pick<T, K>> ? K : never }[keyof T &
          string]
        view: ViewOf<Member<T, N>>
      }
    }[ChildNames<T>]
  | (C extends { work: { spec: infer W } }
      ? { [K in keyof W & string]: Named<Worker<W[K]>, K> }[keyof W & string]
      : never)
  | (C extends { watch: { spec: readonly (infer W)[] } } ? Watched<W> : never)
  | (C extends { each: { spec: { run: infer W; keys: (...args: never[]) => Iterable<infer K> } } }
      ? Named<W, string, K>
      : never)
export type MachineView<S extends Tagged, E extends Tagged, T, C> = View<
  S,
  E,
  PublicRows<T, E>,
  Children<T, C>
>

export type MachineArgs<O, T, Settings> = [O | RequiredBindings<T>] extends [never]
  ? [options?: Settings]
  : [options: Settings]

// Keep both generic interfaces visible so TypeScript can infer the public rows of either.
export type ActorSource<S extends Tagged, E extends Tagged, T, O extends Tagged, R> =
  | Actor<S, E, T, O, R>
  | ActorRef<S, E, T, O, R>

export type ActorArgs<S extends Tagged, E extends Tagged, T, O extends Tagged, R, A> =
  | [app: ActorSource<S, E, T, O, R>]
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
export function observe<S extends Tagged, E extends Tagged, T, O extends Tagged, R>(
  app: ActorSource<S, E, T, O, R>,
): Source<PublicView<S, E, T>> {
  const children = descendants(app)
  const read = reader(app)
  return {
    get: () => read(children?.get()),
    subscribe(notify: () => void) {
      const leave = app.subscribe(notify)
      const unlisten = children?.listen(notify)
      return () => {
        unlisten?.()
        leave()
      }
    },
  } as unknown as Source<PublicView<S, E, T>>
}

function reader<S extends Tagged, E extends Tagged, T>(
  app: Pick<ActorRef<S, E, T, never, never>, "get" | "at"> & {
    [lastActions]?: ActorRef<S, E, T, never, never>["at"]
  },
) {
  let previous: ReturnType<typeof snapshot> | undefined
  return (children?: object) => {
    const state = app.get()
    // A closed child still has a renderable snapshot with revoked actions.
    const actions = (app.at(state._tag) ?? app[lastActions]?.(state._tag))!
    if (previous?.state !== state || previous.actions !== actions || previous.children !== children)
      previous = snapshot(state, { actions, children })
    return previous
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
  C,
>(
  model: Machine<S, E, O, R, T, I, P>,
  options: Options<S, E, O, R, T, G, K> | undefined,
): Source<MachineView<S, Exclude<E, { _tag: P }>, T, C>> {
  const store = (options?.work?.views ?? options?.watch?.views ?? options?.each?.views)?.()
  const app = session(model, { opts: options, store })
  const children = store ?? descendants(app)
  const read = reader(app)
  return {
    get: () => read(children?.get()),
    subscribe(notify: () => void) {
      app.subscribe(notify)
      const unlisten = children?.listen(notify)
      return () => {
        unlisten?.()
        app.stop()
      }
    },
  } as unknown as Source<MachineView<S, Exclude<E, { _tag: P }>, T, C>>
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
