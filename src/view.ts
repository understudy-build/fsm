import type { Actions } from "./actor.js"
import type { GroupCheck, Matches, Prefixes } from "./hierarchy.js"
import { match, type StateMatch } from "./matching.js"
import type { Event, Single, Snapshot } from "./model.js"
import { tree, type Branch } from "./nodes.js"
import type { Notify } from "./work.js"

// A region is there for as long as its state. Any other child can be absent from its own.
type Child = { name: string; from: string; view: unknown; region: boolean }
type ChildAt<C extends Child, K extends string> = C extends Child
  ? K extends C["from"]
    ? C["view"]
    : never
  : never
type Region<C extends Child, K extends string> = C extends { region: true }
  ? K extends C["from"]
    ? C["name"]
    : never
  : never
type Family<C extends Child, K extends string> = [C] extends [never]
  ? unknown
  : {
      readonly children: {
        readonly [N in Extract<C, { region: false }>["name"]]?: ChildAt<Extract<C, { name: N }>, K>
      } & {
        readonly [N in Region<C, K>]: ChildAt<Extract<C, { name: N }>, K>
      }
    }

type Present<R> = { [K in keyof R]-?: Exclude<R[K], undefined> }
type Methods<
  S extends Snapshot,
  E extends Event,
  K extends string,
  R,
  A,
> = undefined extends R[keyof R & string]
  ? Actions<S, E, K, R, A> & Partial<Actions<S, E, K, Present<R>, A>>
  : Actions<S, E, K, R, A>

// Only the children are measured, since no send depends on them. Measuring any other parameter compares
// every send of the machine.
type Cases<
  in out S extends Snapshot,
  in out E extends Event,
  in out T,
  C extends Child,
  in out A = T,
> = {
  [V in S as V["state"]]: V & {
    /** One method per event of this state. They return stale once it is left or entered again. */
    readonly send: Methods<S, E, V["state"], T[V["state"] & keyof T], A>
  } & Family<C, V["state"]>
}

type Owners<V, A extends string> = {
  [K in keyof V]: V[K] extends { send: infer Methods }
    ? A extends keyof Methods
      ? V[K] & { readonly send: Required<Pick<Methods, A>> }
      : never
    : never
}[keyof V]

type PresentChild<V, N extends string> = {
  [K in keyof V]: V[K] extends { readonly children: infer Ch }
    ? N extends keyof Ch
      ? [Exclude<Ch[N], undefined>] extends [never]
        ? never
        : V[K] & { readonly children: Required<Pick<Ch, N>> }
      : never
    : never
}[keyof V]
type ChildMethods<V, C extends Child> = [C] extends [never]
  ? {}
  : {
      hasChild<N extends C["name"]>(name: N & Single<N>): this is PresentChild<V, N>
      hasChild(name: C["name"]): boolean
    }
// The unreachable branch only infers T from the argument.
type Target<T, Name, Group> = [T] extends [string] ? Name : T extends never ? T : Group
export interface ViewMethods<
  V,
  E extends string,
  Names extends string = (keyof V & string) | Prefixes<keyof V & string>,
> extends StateMatch<V> {
  is<K extends Names>(state: K & Single<K>): this is Matches<V, K>
  is(state: Names): boolean
  is<G extends GroupCheck<keyof V & string>>(group: G & Single<G>): this is V[G["names"][number]]
  // The compiler explains the last overload, so it checks a name against names and a group against groups.
  is<T>(target: Target<T, Names, GroupCheck<keyof V & string>>): boolean
  accepts<A extends E>(event: A & Single<A>): this is Owners<V, A>
  accepts(event: E): boolean
}

// Optional never lets a caller try an event before selecting a state: send.retry?.().
type LiveCases<V extends Record<keyof V, { send: object }>, E extends string> = {
  [K in keyof V]: Exclude<E, keyof V[K]["send"]> extends infer Missing extends string
    ? [Missing] extends [never]
      ? V[K]
      : V[K] & { readonly send: Partial<Record<Missing, never>> }
    : never
}[keyof V]
type Live<
  V extends Record<keyof V, { send: object }>,
  E extends string,
  C extends Child = never,
> = [C] extends [never]
  ? ViewMethods<V, E> & LiveCases<V, E>
  : ViewMethods<V, E> & ChildMethods<V, C> & LiveCases<V, E>
export type View<S extends Snapshot, E extends Event, T, C extends Child = never> =
  Cases<S, E, T, C> extends infer V extends Record<keyof V, { send: object }>
    ? Live<V, E["type"], C>
    : never

/** Keep the methods on the render snapshot, never on a domain object. */
export function render(
  current: Snapshot,
  options: { send: object; children?: object | undefined },
) {
  const { state } = current
  const { send, children } = options
  const view = {
    ...current,
    send,
    ...(children && {
      children,
      hasChild(name: string) {
        return (
          Object.hasOwn(children, name) && (children as Record<string, unknown>)[name] !== undefined
        )
      },
    }),
    is(target: string | GroupCheck<string>) {
      return typeof target === "string"
        ? state === target || state.startsWith(target + ".")
        : target.matches(current)
    },
    accepts(event: string) {
      return Object.hasOwn(send, event)
    },
    match,
  }
  return view
}

// One commit can publish many children. Copy on the first write after a
// reader, so even a cold render keeps its snapshot and a broadcast copies once.
export function views(handles: object) {
  let children: Record<string, unknown> = Object.create(null)
  let shared = false
  /** Whether a name came or went since the last read. */
  let reshaped = true
  /** Whether an absent child would read as a member of every object, such as "constructor". */
  let odd = true
  /** The names whose value is still a function that builds it. */
  const late = new Set<string>()
  const listeners = new Set<() => void>()
  /** A function builds its value at the next read, so that a thousand starts build one collection. */
  function publish({ name, notify }: { name: string; notify?: Notify | undefined }, next: unknown) {
    if (shared) {
      children = odd ? { __proto__: null, ...children } : { ...children }
      shared = false
    }
    late.delete(name)
    reshaped ||= next === undefined || !Object.hasOwn(children, name)
    if (next === undefined) delete children[name]
    else children[name] = next
    if (typeof next === "function") late.add(name)
    if (notify && listeners.size) {
      const current = [...listeners]
      for (const listener of current) if (listeners.has(listener)) notify(listener, undefined)
    }
  }
  return {
    publish,
    get() {
      for (const name of late) {
        children[name] = (children[name] as () => unknown)()
        if (children[name]) continue
        delete children[name]
        reshaped = true
      }
      late.clear()
      if (reshaped) {
        odd = Object.keys(handles).some((name) => name in Object.prototype)
        // V8 copies a plain object made in one go 100 times as fast as one without a prototype, one
        // that lost a key, or one that grew past 128 keys.
        if (!odd) children = Object.fromEntries(Object.entries(children))
        reshaped = false
      }
      shared = true
      return children
    },
    clear: () => listeners.clear(),
    listen(notify: () => void) {
      const entry = () => notify()
      listeners.add(entry)
      return () => listeners.delete(entry)
    },
  }
}

export function descendants(app: object) {
  // Child sessions keep their branch under a private symbol on the handle table.
  const owner = app as { children?: { [tree]?: Branch } }
  return owner.children?.[tree]?.views
}
