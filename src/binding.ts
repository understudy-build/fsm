import { session, type Actions, type Actor, type ActorRef, type Key, type Options } from "./actor.js"
import type { ChildRef, ChildNames, Member, RequiredBindings } from "./child.js"
import type { Events } from "./activity.js"
import type { Machine } from "./machine.js"
import type { Readable, Tagged } from "./model.js"
import type { Groups } from "./work.js"

type Available<S extends Tagged, E extends Tagged, T> = {
  [K in S["_tag"]]: Actions<S, E, K, T[K & keyof T]> &
    Partial<Record<Exclude<E["_tag"], keyof Actions<S, E, K, T[K & keyof T]>>, never>>
}[S["_tag"]]

// Export only the public handlers, even when a service shares an event name.
type PublicRows<T, E extends Tagged> = {
  [K in keyof T]: { [J in keyof Events<T[K]> as J extends E["_tag"] ? J : never]: T[K][J] }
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

export type { Installed } from "./work.js"
type Worker<J> = J extends { readonly run: infer Run } ? Run : J
type Named<J, K = never> = J extends {
  readonly as: infer Name extends string
  get: (...args: never[]) => infer A
}
  ? A extends ChildRef<infer S, infer E, infer T, infer _O, infer _R>
    ? {
        name: Name
        view: [K] extends [never] ? PublicView<S, E, T> : ReadonlyMap<K, PublicView<S, E, T>>
      }
    : never
  : never
type Children<T, C> =
  | { [N in ChildNames<T>]: { name: N; view: ViewOf<Member<T, N>> } }[ChildNames<T>]
  | (C extends { work: { spec: infer W } } ? Named<Worker<W[keyof W]>> : never)
  | (C extends { watch: { spec: readonly (infer W)[] } } ? Named<Worker<W>> : never)
  | (C extends { each: { spec: { run: infer W; keys: (...args: never[]) => Iterable<infer K> } } }
      ? Named<W, K>
      : never)
export type MachineView<S extends Tagged, E extends Tagged, T, C> = [Children<T, C>] extends [never]
  ? PublicView<S, E, T>
  : PublicView<S, E, T> & {
      readonly children: { readonly [Child in Children<T, C> as Child["name"]]?: Child["view"] }
    }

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
export function observe<S extends Tagged, E extends Tagged, T>(
  app: Pick<ActorRef<S, E, T, never, never>, "get" | "at" | "subscribe">,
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
): Source<MachineView<S, Exclude<E, { _tag: P }>, T, {}>> {
  const jobs = [
    ...Object.values(options?.work?.spec ?? {}),
    ...(options?.watch?.spec ?? []),
    options?.each?.spec,
  ]
  const named =
    model.plans.some((plan) => plan.kind === "child") ||
    jobs.some((job) => {
      const run = job && typeof job === "object" && "run" in job ? job.run : job
      return typeof run === "function" && "as" in run && typeof run.as === "string"
    })
  // A named child can change without a parent transition. Keep each render's
  // dictionary immutable, including the empty one used for server rendering.
  let children: Record<string, unknown> = Object.create(null)
  let changed: (() => void) | undefined
  const app = session(model, {
    opts: options,
    publish(name, change) {
      const next = change(children[name])
      children = { __proto__: null, ...children }
      if (next === undefined) delete children[name]
      else children[name] = next
      changed?.()
    },
  })
  const read = observe(app).get
  let last: ReturnType<typeof read> | undefined
  let snapshot: ReturnType<typeof read> & { children: typeof children }
  return {
    get() {
      const view = read()
      if (!named) return view
      if (last !== view || snapshot.children !== children) {
        last = view
        snapshot = { ...view, children }
      }
      return snapshot
    },
    subscribe(notify) {
      changed = notify
      app.subscribe(notify)
      return () => {
        changed = undefined
        app.stop()
      }
    },
  } as Source<MachineView<S, Exclude<E, { _tag: P }>, T, {}>>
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
