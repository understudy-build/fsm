import { session, type Key, type Observable, type Options } from "./actor.js"
import type {
  ChildKey,
  ChildKeyed,
  ChildNames,
  Member,
  RegionNames,
  RowChildNames,
} from "./child.js"
import type { PathOf, LeavesOf } from "./derive.js"
import type { Machine } from "./machine.js"
import type { Event, Readable, Snapshot } from "./model.js"
import type { Position } from "./tree.js"
import { descendants, type View } from "./view.js"

/** Component props for the state and public methods of a machine. */
export type ViewOf<M, K extends PathOf<M> = PathOf<M>> =
  M extends Machine<infer S, infer E, infer _O, infer _R, infer T, infer _I, infer P>
    ? Extract<MachineView<S, Exclude<E, { type: P }>, T>, { state: LeavesOf<M, K> }>
    : never

export type { Checked, Omitted } from "./child.js"
type ChildView<T, N> =
  ChildKeyed<T, N> extends true
    ? ReadonlyMap<ChildKey<T, N>, ViewOf<Member<T, N>>>
    : ViewOf<Member<T, N>>
type Children<T, CN extends string = ChildNames<T>> = [CN] extends [never]
  ? never
  : {
      [N in CN]: {
        name: N
        from: { [K in keyof T & string]: N extends RowChildNames<T[K]> ? K : never }[keyof T &
          string]
        view: ChildView<T, N>
        region: N extends RegionNames<T> ? true : false
      }
    }[CN]
export type MachineView<S extends Snapshot, E extends Event, T> = View<S, E, T, Children<T>>

/** An actor, or a child borrowed from its owner. Reading the view it already has is cheap to infer. */
export type Viewed<V> = Readable<Snapshot> & { readonly view: V }

export type ActorArgs<V, S extends Snapshot, A> =
  | [app: Viewed<V>]
  | [app: Readable<S>, select: (state: S) => A]

export type Source<V> = {
  readonly get: () => V
  readonly subscribe: (notify: () => void) => () => void
}

/** Repeated reads of one immutable state must return the same selection, even if it allocates. */
export function projection<S extends Snapshot, A>(select: (state: S) => A) {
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

/** Follow an actor and its children: `get` returns actor.view. */
export function observe<V>(app: Viewed<V>): Source<V> {
  const children = descendants(app)
  return {
    get: () => app.view,
    subscribe(notify: () => void) {
      const leave = app.subscribe(notify)
      const unlisten = children?.listen(notify)
      return () => {
        unlisten?.()
        leave()
      }
    },
  }
}

export interface PersistBinding<S extends Snapshot = Snapshot, T = any> {
  readonly key: Key
  readonly load?:
    | (() =>
        | {
            readonly initial?: S
            readonly restore?: Position<S, T>
            /** Replaces the `attach` of the binding for the component that loaded this. */
            readonly attach?: PersistBinding<S, T>["attach"]
          }
        | undefined)
    | undefined
  readonly attach: (
    app: Observable<S> & { readonly children?: unknown },
    /** Whether the state changed while nothing was attached, such as a send from a layout effect. */
    options: { readonly moved: boolean },
  ) => () => void
}

export type OwnOptions<S extends Snapshot, E extends Event, O, T> = Options<S, E, O, T> & {
  readonly persist?: PersistBinding<NoInfer<S>, NoInfer<T>> | undefined
}

/** A component owns a single subscription. Disposing it revokes even a finishing task. */
export function own<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  options: OwnOptions<S, E, O, T> | undefined,
): Source<MachineView<S, Exclude<E, { type: P }>, T>> {
  const binding = options?.persist
  const loaded =
    options?.initial === undefined && options?.restore === undefined ? binding?.load?.() : undefined
  const opts = loaded
    ? (Object.defineProperties(
        {},
        {
          ...Object.getOwnPropertyDescriptors(options),
          ...Object.getOwnPropertyDescriptors(loaded),
        },
      ) as Options<S, E, O, T>)
    : options
  const app = session(model, { opts })
  const children = descendants(app)
  let seen = app.get()
  return {
    get: app.view,
    subscribe(notify: () => void) {
      // Work starts with the subscription and can commit at once.
      const change = { moved: app.get() !== seen }
      const unpersist = loaded?.attach ? loaded.attach(app, change) : binding?.attach(app, change)
      try {
        app.subscribe(notify)
      } catch (cause) {
        unpersist?.()
        throw cause
      }
      const unlisten = children?.listen(notify)
      return () => {
        seen = app.get()
        unpersist?.()
        unlisten?.()
        app.detach()?.()
      }
    },
  } as unknown as Source<MachineView<S, Exclude<E, { type: P }>, T>>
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
