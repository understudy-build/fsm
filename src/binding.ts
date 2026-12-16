import type { PathOf, LeavesOf } from "./derive.js"
import { session, type Actor, type ActorRef, type Options } from "./actor.js"
import type {
  ChildKey,
  ChildKeyed,
  ChildNames,
  Member,
  RequiredBindings,
  RowChildNames,
} from "./child.js"
import type { Machine } from "./machine.js"
import type { Readable, Tagged } from "./model.js"

import { lastActions, snapshot, descendants, type View } from "./view.js"

export type PublicView<S extends Tagged, E extends Tagged, T> = MachineView<S, E, T>
/** Component props for the state and public methods of a machine. */
export type ViewOf<M, K extends PathOf<M> = PathOf<M>> =
  M extends Machine<infer S, infer E, infer _O, infer _R, infer T, infer _I, infer P>
    ? Extract<PublicView<S, Exclude<E, { _tag: P }>, T>, { state: { _tag: LeavesOf<M, K> } }>
    : never

export type { Installed } from "./work.js"
type ChildView<T, N> =
  ChildKeyed<T, N> extends true
    ? ReadonlyMap<ChildKey<T, N>, ViewOf<Member<T, N>>>
    : ViewOf<Member<T, N>>
type Children<T, CN extends string = ChildNames<T>> = [CN] extends [never]
  ? never
  : {
      [N in CN]: {
        name: N
        from: { [K in keyof T & string]: N extends RowChildNames<T[K]> ? K : never }[keyof T & string]
        view: ChildView<T, N>
      }
    }[CN]
export type MachineView<S extends Tagged, E extends Tagged, T> = View<S, E, T, Children<T>>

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
    const actions = (app.at(state._tag as never) ?? app[lastActions]?.(state._tag as never))!
    if (previous?.state !== state || previous.actions !== actions || previous.children !== children)
      previous = snapshot(state, { actions, children })
    return previous
  }
}

/** A component owns a single subscription. Disposing it revokes even a finishing task. */
export function own<S extends Tagged, E extends Tagged, O extends Tagged, R, T, I, P extends E["_tag"]>(
  model: Machine<S, E, O, R, T, I, P>,
  options: Options<S, E, O, R, T> | undefined,
): Source<MachineView<S, Exclude<E, { _tag: P }>, T>> {
  const app = session(model, { opts: options })
  const children = descendants(app)
  const read = reader(app)
  return {
    get: () => read(children?.get()),
    subscribe(notify: () => void) {
      app.subscribe(notify)
      const unlisten = children?.listen(notify)
      return () => {
        unlisten?.()
        app.detach()?.()
      }
    },
  } as unknown as Source<MachineView<S, Exclude<E, { _tag: P }>, T>>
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
