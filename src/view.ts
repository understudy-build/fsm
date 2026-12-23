import type { GroupCheck } from "./hierarchy.js"
import type { Notify } from "./work.js"
import { tree, type Branch } from "./tree.js"
import type { Actions } from "./actor.js"
import type { Event, Single, Snapshot } from "./model.js"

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

type Cases<S extends Snapshot, E extends Event, T, C extends Child, A = T> = {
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

type Arms<V> = { readonly [K in keyof V]: (view: V[K]) => unknown }
type Handled<A> = { [K in keyof A]-?: undefined extends A[K] ? never : K }[keyof A]
type PartialArms<V> = { [K in keyof V]?: Arms<V>[K] | undefined }
type Eligible<V, T extends { readonly state: string }> = T["state"] & keyof V
// Arms that read their view are inferred last. Until then A is never and every arm is optional.
// An arm of the wrong type makes A its constraint, where every arm may be undefined.
type Complete<A, V, K extends keyof V> = [A] extends [never]
  ? { readonly [S in K]?: Arms<V>[S] } & { readonly [S in Exclude<keyof V, K>]?: Arms<V>[S] }
  : [Exclude<K, Handled<A>>] extends [never]
    ? A & Record<Exclude<keyof A, keyof V>, never>
    : [Exclude<K, keyof A>] extends [never]
      ? Pick<Arms<V>, K>
      : MissingCases<Exclude<K, keyof A>>
// An error prints this name and the states to add, instead of every view of the machine.
type MissingCases<K extends PropertyKey> = { readonly [S in K]: object }
type Returns<A> = ReturnType<Extract<A[keyof A], (...args: never[]) => unknown>>

type Prefixes<K extends string> = [Extract<K, `${string}.${string}`>] extends [never]
  ? never
  : K extends `${infer Head}.${infer Rest}`
    ? Head | `${Head}.${Prefixes<Rest>}`
    : never
type Matches<V, P extends string> = [Extract<keyof V & string, `${string}.${string}`>] extends [never]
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
// The unreachable branch only infers T from the argument.
type Target<T, Name, Group> = [T] extends [string] ? Name : T extends never ? T : Group
export interface ViewMethods<
  V,
  E extends string,
  Names extends string = (keyof V & string) | Prefixes<keyof V & string>,
> {
  is<K extends Names>(state: K & Single<K>): this is Matches<V, K>
  is(state: Names): boolean
  is<G extends GroupCheck<keyof V & string>>(group: G & Single<G>): this is V[G["names"][number]]
  // The compiler explains the last overload, so it checks a name against names and a group against groups.
  is<T>(target: Target<T, Names, GroupCheck<keyof V & string>>): boolean
  accepts<A extends E>(event: A & Single<A>): this is Owners<V, A>
  accepts(event: E): boolean
  match<T extends { state: string }, const A extends PartialArms<V> = never>(
    this: T,
    arms: Complete<A, V, Eligible<V, T>>,
  ): Returns<A>
  match<T extends { state: string }, const A extends PartialArms<V>, F>(
    this: T,
    arms: A & Record<Exclude<keyof A, keyof V>, never>,
    options: { otherwise: (view: Exclude<T, { state: Handled<A> }>) => F },
  ): Returns<A> | F
}

// Optional never lets a caller try an event before selecting a state: send.retry?.().
type LiveCases<V extends Record<keyof V, { send: object }>, E extends string> = {
  [K in keyof V]: Exclude<E, keyof V[K]["send"]> extends infer Missing extends string
    ? [Missing] extends [never]
      ? V[K]
      : V[K] & { readonly send: Partial<Record<Missing, never>> }
    : never
}[keyof V]
type Live<V extends Record<keyof V, { send: object }>, E extends string, C extends Child = never> = [
  C,
] extends [never]
  ? ViewMethods<V, E> & LiveCases<V, E>
  : ViewMethods<V, E> & ChildMethods<V, C> & LiveCases<V, E>
export type View<S extends Snapshot, E extends Event, T, C extends Child = never> =
  Cases<S, E, T, C> extends infer V extends Record<keyof V, { send: object }>
    ? Live<V, E["type"], C>
    : never

/** Keep the methods on the render snapshot, never on a domain object. */
export function render(
  current: Snapshot,
  { send, children }: { send: object; children?: object | undefined },
) {
  const { state } = current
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
    match(
      arms: Record<string, (view: unknown) => unknown>,
      options?: { otherwise: (view: unknown) => unknown },
    ) {
      const arm = Object.hasOwn(arms, state) && arms[state]
      if (arm) return arm(view)
      if (options) return options.otherwise(view)
      throw new TypeError(`Missing handler for "${state}"`)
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
