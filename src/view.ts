import type { GroupCheck } from "./hierarchy.js"
import type { Notify } from "./work.js"
import { tree, type Branch } from "./tree.js"
import type { Actions } from "./actor.js"
import type { AutoTable } from "./machine.js"
import type { Single, Tagged, Variant } from "./model.js"

// Adapters can re-read the final snapshot of a revoked child. Its actions always return stale.
export const lastActions = Symbol("lastActions")

type Child = { name: string; from: string; view: unknown }
type ChildAt<C extends Child, K extends string> = C extends Child
  ? K extends C["from"]
    ? C["view"]
    : never
  : never
type Family<C extends Child, K extends string> = [C] extends [never]
  ? {}
  : {
      readonly children: { readonly [N in C["name"]]?: ChildAt<Extract<C, { name: N }>, K> }
    }

type Present<R> = { [K in keyof R]-?: Exclude<R[K], undefined> }
type Methods<S extends Tagged, E extends Tagged, K extends string, R, A> = undefined extends R[keyof R &
  string]
  ? Actions<S, E, K, R, A> & Partial<Actions<S, E, K, Present<R>, A>>
  : Actions<S, E, K, R, A>

type CaseRow<S extends Tagged, E extends Tagged, K extends string, R, C extends Child, A> =
  Methods<S, E, K, R, A> extends infer M
    ? [C] extends [never]
      ? {
          readonly state: Variant<S, K>
          /** Visit-bound methods strictly valid in this state. */
          readonly send: M
          /** Tolerant view of actions across the machine; unavailable events are typed as optional never. */
          readonly actions: M
        }
      : {
          readonly state: Variant<S, K>
          /** Visit-bound methods strictly valid in this state. */
          readonly send: M
          /** Tolerant view of actions across the machine; unavailable events are typed as optional never. */
          readonly actions: M
        } & Family<C, K>
    : never

type Cases<S extends Tagged, E extends Tagged, T, C extends Child, A = AutoTable<T>> = {
  [K in S["_tag"]]: CaseRow<S, E, K, T[K & keyof T], C, A>
}

type Owners<V, A extends string> = {
  [K in keyof V]: V[K] extends { actions: infer Methods }
    ? A extends keyof Methods
      ? V[K] & { readonly actions: Required<Pick<Methods, A>> }
      : never
    : never
}[keyof V]

type Arms<V> = { readonly [K in keyof V]: (view: V[K]) => unknown }
type Handled<A> = { [K in keyof A]-?: undefined extends A[K] ? never : K }[keyof A]
type PartialArms<V> = { [K in keyof V]?: Arms<V>[K] | undefined }
type Eligible<V, T> = T extends { readonly state: { readonly _tag: infer K } } ? K & keyof V : keyof V
type Returns<A> = ReturnType<Extract<A[keyof A], (...args: never[]) => unknown>>

type Prefixes<K extends string> = [Extract<K, `${string}.${string}`>] extends [never]
  ? never
  : K extends `${infer Head}.${infer Rest}`
    ? Head | `${Head}.${Prefixes<Rest>}`
    : never
type MatchesTag<V, P extends string> = [Extract<keyof V & string, `${string}.${string}`>] extends [
  never,
]
  ? V[P & keyof V]
  : P extends keyof V
    ? V[P | Extract<keyof V & string, `${P}.${string}`>]
    : V[Extract<keyof V & string, `${P}.${string}`>]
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
export interface ViewMethods<
  V,
  E extends string,
  Tags extends string = (keyof V & string) | Prefixes<keyof V & string>,
> {
  is<K extends Tags>(tag: K & Single<K>): this is MatchesTag<V, K>
  is(tag: Tags): boolean
  is<G extends GroupCheck<keyof V & string>>(group: G & Single<G>): this is V[G["tags"][number]]
  is(group: GroupCheck<keyof V & string>): boolean
  can<A extends E>(action: A & Single<A>): this is Owners<V, A>
  can(action: E): boolean
  match<T extends { state: Tagged }, const A extends PartialArms<V>>(
    this: T,
    arms: A & Pick<Arms<V>, Eligible<V, T>> & Record<Exclude<keyof A, keyof V>, never>,
  ): Returns<A>
  match<T extends { state: Tagged }, const A extends PartialArms<V>, F>(
    this: T,
    arms: A & Record<Exclude<keyof A, keyof V>, never>,
    options: { otherwise: (view: Exclude<T, { state: { _tag: Handled<A> } }>) => F },
  ): Returns<A> | F
}

// Optional never keeps tolerant access available until the caller selects a row.
type LiveCases<V extends Record<keyof V, { actions: object }>, E extends string> = {
  [K in keyof V]: Exclude<E, keyof V[K]["actions"]> extends infer Missing extends string
    ? [Missing] extends [never]
      ? V[K]
      : V[K] & { readonly actions: Partial<Record<Missing, never>> }
    : never
}[keyof V]
type Live<V extends Record<keyof V, { actions: object }>, E extends string, C extends Child = never> = [
  C,
] extends [never]
  ? ViewMethods<V, E> & LiveCases<V, E>
  : ViewMethods<V, E> & ChildMethods<V, C> & LiveCases<V, E>
export type View<S extends Tagged, E extends Tagged, T, C extends Child = never> =
  Cases<S, E, T, C> extends infer V extends Record<keyof V, { actions: object }>
    ? Live<V, E["_tag"], C>
    : never

/** Keep the methods on the render snapshot, never on a domain object. */
export function snapshot(
  state: Tagged,
  { actions, children }: { actions: object; children?: object | undefined },
) {
  const view = {
    state,
    send: actions,
    actions,
    ...(children && {
      children,
      hasChild(name: string) {
        return (
          Object.hasOwn(children, name) && (children as Record<string, unknown>)[name] !== undefined
        )
      },
    }),
    is(tag: string | GroupCheck<string>) {
      return typeof tag === "string"
        ? state._tag === tag || state._tag.startsWith(tag + ".")
        : tag.matches(state)
    },
    can(action: string) {
      return Object.hasOwn(actions, action)
    },
    match(
      arms: Record<string, (view: unknown) => unknown>,
      options?: { otherwise: (view: unknown) => unknown },
    ) {
      const arm = Object.hasOwn(arms, state._tag) && arms[state._tag]
      if (arm) return arm(view)
      if (options) return options.otherwise(view)
      throw new TypeError(`Missing handler for "${state._tag}"`)
    },
  }
  return view
}

// Child commits can change a render without a parent transition. Never mutate
// a dictionary already returned to a reader (including the cold SSR snapshot).
export function views() {
  let children: Record<string, unknown> = Object.create(null)
  const listeners = new Set<() => void>()
  function publish({ name, notify }: { name: string; notify?: Notify | undefined }, next: unknown) {
    children = { __proto__: null, ...children }
    if (next === undefined) delete children[name]
    else children[name] = next
    if (notify && listeners.size) {
      const current = [...listeners]
      for (const listener of current) if (listeners.has(listener)) notify(listener, undefined)
    }
  }
  return {
    publish,
    get: () => children,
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
