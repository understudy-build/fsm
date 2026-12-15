import type { GroupCheck } from "./hierarchy.js"
import type { Publish } from "./work.js"
import { tree, type Branch } from "./tree.js"
import type { Actions } from "./actor.js"
import type { AutoTable } from "./machine.js"
import type { Tagged, Variant } from "./model.js"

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
type Methods<S extends Tagged, E extends Tagged, K extends string, R, A> =
  R extends Present<R>
    ? Actions<S, E, K, R, A>
    : Actions<S, E, K, R, A> & Partial<Actions<S, E, K, Present<R>, A>>

type Cases<S extends Tagged, E extends Tagged, T, C extends Child, A = AutoTable<T>> = {
  [K in S["_tag"]]: {
    readonly state: Variant<S, K>
    readonly actions: Methods<S, E, K, T[K & keyof T], A>
  } & Family<C, K>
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

// A dynamic union cannot exclude every possible name on the false branch.
type Single<K, All = K> = K extends unknown ? ([All] extends [K] ? K : never) : never
export interface ViewMethods<V, E extends string> {
  is<K extends keyof V>(tag: K & Single<K>): this is V[K]
  is(tag: keyof V): boolean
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
type Live<V extends Record<keyof V, { actions: object }>, E extends string> = ViewMethods<V, E> &
  {
    [K in keyof V]: [Exclude<E, keyof V[K]["actions"]>] extends [never]
      ? V[K]
      : V[K] & {
          readonly actions: Partial<Record<Exclude<E, keyof V[K]["actions"]>, never>>
        }
  }[keyof V]
export type View<S extends Tagged, E extends Tagged, T, C extends Child = never> =
  Cases<S, E, T, C> extends infer V extends Record<keyof V, { actions: object }>
    ? Live<V, E["_tag"]>
    : never

/** Keep the methods on the render snapshot, never on a domain object. */
export function snapshot(
  state: Tagged,
  { actions, children }: { actions: object; children?: object | undefined },
) {
  const view = {
    state,
    actions,
    ...(children && { children }),
    is(tag: string | GroupCheck<string>) {
      return typeof tag === "string" ? state._tag === tag : tag.matches(state)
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
  const publish: Publish = ({ name, notify }, change) => {
    const next = change(children[name])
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
