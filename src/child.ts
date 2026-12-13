import { open, stale, type ActorRef, type Key, type Options } from "./actor.js"
import type { MachineArgs, PublicRef } from "./binding.js"
import type { Machine } from "./machine.js"
import type { Readable, Tagged, Variant } from "./model.js"
import { configure, host, type Groups, type Scope } from "./work.js"

// Retain literal event names even in a contextually typed result mapper.
type Tag = "" | (string & {})
type Result = Tag | { readonly _tag: Tag }
type Done<S extends Tagged> = {
  [K in S["_tag"]]?: Result | ((state: Variant<S, K>) => Result)
}
type Reply<D> = D extends (...args: never[]) => infer V ? V : D
type Parent<E> = Pick<Scope<unknown, never>, typeof host | "signal"> & {
  readonly send: (event: E) => void
}

export type ChildOf<M> =
  M extends Machine<infer S, infer E, infer O, infer R, infer T, infer _I, infer P>
    ? PublicRef<S, Exclude<E, { _tag: P }>, T, O, R>
    : never

function member(source: object | Key) {
  return typeof source === "object" ? undefined : source
}

export interface Slot<
  A,
  E,
  Source extends object | Key = Tagged | Key,
  Name extends string | undefined = string | undefined,
> {
  readonly as: Name
  (source: Source, scope: Parent<E>): void
  readonly get: (
    parent: Pick<Readable<Tagged>, "get">,
    ...keys: [Source] extends [Key] ? [key: Source] : [key?: Extract<Source, Key>]
  ) => A | undefined
}

/** Use as a state worker, a shared watch or a keyed worker. Each parent owns distinct sessions. */
export function child<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
  Source extends object | Key = Tagged | Key,
  const Name extends string | undefined = undefined,
  const D extends Done<S> = {},
  const G extends Groups<S> = [],
  const K extends Key = Key,
>(
  model: Machine<S, E, O, R, T, I, P>,
  ...[settings]: MachineArgs<
    O,
    T,
    Options<S, E, O, R, T, G, K, S | ((source: Source) => NoInfer<S>)> & {
      /** Expose this child under children[name] in useMachine. */
      readonly as?: Name
      readonly done?: Done<S> & D & Record<Exclude<keyof D, S["_tag"]>, never>
    }
  >
): Slot<PublicRef<S, Exclude<E, { _tag: P }>, T, O, R>, Reply<D[keyof D]>, Source, Name> {
  type Public = Exclude<E, { _tag: P }>
  type Handle = PublicRef<S, Public, T, O, R>
  type Message = Reply<D[keyof D]>
  const parents = new WeakMap<Readable<Tagged>["get"], Map<Key | undefined, Handle>>()

  // A component may supply live callbacks without replacing the slot or its sessions.
  const bind = (options: typeof settings) => (source: Source, scope: Parent<Message>) => {
    const { [host]: parent, signal } = scope
    // All views of one session share its get function, including borrowed parents.
    const key = member(source)
    const active = parents.get(parent.get) ?? new Map<Key | undefined, Handle>()
    if (active.has(key)) throw new TypeError("This child is already active. Use a separate child slot.")
    const initial = options?.initial
    // Resolve the per-visit initializer before entering the ordinary session. Required
    // services and output handlers are checked at the child() call site.
    const opts = {
      ...options,
      initial: typeof initial === "function" ? initial(source) : initial,
      clock: options?.clock ?? parent.clock,
      get onStep() {
        return options?.onStep
      },
      get onOutput() {
        return options?.onOutput
      },
      get onError() {
        return options?.onError ?? parent.report
      },
    } as unknown as Options<S, E, O, R, T, G, K>
    if (signal.aborted) return
    const current = () => active.get(key) === handle
    const app = open(model, { opts, child: { current, complete } })
    const name = options?.as
    let shown: object | undefined
    function show(state?: S) {
      if (name === undefined || !parent.publish || (!state && !shown)) return
      const next = state && { state, actions: app.at(state._tag) }
      parent.publish(name, (previous) => {
        // Only the child that published a view can replace or remove it.
        const entry = key !== undefined && previous instanceof Map ? previous.get(key) : previous
        if (entry !== shown) throw new TypeError(`Child "${name}" is already active`)
        shown = next
        if (key === undefined) return next
        const members = new Map(previous instanceof Map ? previous : [])
        if (next) members.set(key, next)
        else members.delete(key)
        return members.size ? members : undefined
      })
    }
    function close() {
      if (!current()) return
      active.delete(key)
      if (!active.size) parents.delete(parent.get)
      signal.removeEventListener("abort", close)
      app.stop()
      show()
    }
    function complete(state: S) {
      if (!current()) return
      if (!options?.done || !Object.hasOwn(options.done, state._tag)) return show(state)
      // The state tag selects the matching variant and its exact parent reply.
      const done = options.done[state._tag as keyof D] as Message | ((state: S) => Message)
      close()
      scope.send(typeof done === "function" ? done(state) : done)
    }
    const handle: ActorRef<S, Public, T, O, R> = {
      get: app.get,
      at: app.at,
      can: (event) => current() && app.can(event),
      send: (event) => (current() ? app.send(event) : stale),
      subscribe: (listener) => (current() ? app.subscribe(listener) : () => {}),
    }
    parents.set(parent.get, active)
    // The session already filters out the private edges omitted by PublicRows.
    active.set(key, handle as Handle)
    signal.addEventListener("abort", close, { once: true })
    try {
      complete(app.get())
      if (current()) app.start()
    } catch (error) {
      close()
      throw error
    }
  }

  return Object.assign(bind(settings), {
    [configure]: { settings, bind },
    as: settings?.as as Name,
    get: (parent: Pick<Readable<Tagged>, "get">, key?: Key) => parents.get(parent.get)?.get(key),
  })
}
