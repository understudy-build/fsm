import type { Scalar } from "./author.js"

declare const process: { env: { NODE_ENV?: string } }

// A browser bundler can replace process.env.NODE_ENV without defining process.
// Probe that exact expression so a raw ESM import still defaults to production.
export const rawBrowser = /* @__PURE__ */ (() => {
  try {
    void process.env.NODE_ENV
    return false
  } catch {
    return true
  }
})()

export const cancelled = /* @__PURE__ */ Object.freeze({ _tag: "cancelled" })
export const stopped = /* @__PURE__ */ Object.freeze({ _tag: "stopped" })

export function deferred() {
  let complete!: (reply: (Tagged & { value?: unknown; error?: unknown }) | Promise<Tagged>) => void
  const promise = new Promise<Tagged>((resolve) => {
    complete = resolve
  })
  return { promise, complete }
}

export function invalid(message: string): never {
  throw new TypeError(message)
}

const proto = Object.getPrototypeOf
export function plain(value: unknown): value is Record<PropertyKey, unknown> {
  return !!value && typeof value === "object" && !(proto(value) && proto(proto(value)))
}

/** Bound actions and direct task results carry the same record or single value. */
export function payload(value: unknown): Record<PropertyKey, unknown> {
  if (value === null || typeof value !== "object") return { value }
  return plain(value) && Reflect.ownKeys(value).every({}.propertyIsEnumerable, value)
    ? value
    : invalid(
        (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
          ? "FSM6"
          : "Expected plain fields with enumerable keys",
      )
}

export type Tagged = { readonly _tag: string }
export type Variant<U extends Tagged, K extends string> = Extract<U, { readonly _tag: K }>
type SingleTag<K extends string, All = K> = K extends string ? ([All] extends [K] ? K : never) : never
export type Bare<U extends Tagged> = U extends Tagged
  ? keyof U extends "_tag"
    ? SingleTag<U["_tag"]>
    : { readonly _tag: U["_tag"] } extends U
      ? SingleTag<U["_tag"]>
      : never
  : never
export type Input<U extends Tagged> = U | Bare<U>

export type Accepted<S, O> = {
  readonly _tag: "accepted"
  readonly kind: "enter" | "stay"
  readonly state: S
  readonly outputs: readonly O[]
}

export type Step<S extends Tagged, O extends Tagged = never, R = never> =
  | Accepted<S, O>
  | ([R] extends [never] ? never : { readonly _tag: "refused"; readonly reason: R })
  | { readonly _tag: "ignored" }

export type Transition<S extends Tagged, E extends Tagged, O extends Tagged = never, R = never> = {
  readonly prev: S
  readonly event: E
  readonly step: Step<S, O, R>
}

export type Edge<S extends Tagged, E extends Tagged> = {
  readonly automatic?: true
  readonly kind: "enter" | "stay"
  readonly from: S["_tag"]
  readonly event: E["_tag"]
  readonly to: S["_tag"]
}

// Omit loses named fields when a schema also allows arbitrary string keys.
export type Untagged<E> = { [K in keyof E as Exclude<K, "_tag">]: E[K] }
type Fields<E> = Untagged<E> & { readonly _tag?: never }
// Distribute before looking at keys. Two alternatives may share only their tag.
export type Args<E extends Tagged> = E extends Tagged
  ? keyof E extends "_tag"
    ? []
    : [Scalar<E>] extends [never]
      ? {} extends Fields<E>
        ? [fields?: Fields<E>]
        : [fields: Fields<E>]
      : [value: Scalar<E>]
  : never

export const trail = Symbol()
export const bind = Symbol()
export const runtime = Symbol()
export const startup = Symbol()
export type Path = { [trail]?: { path: Edge<Tagged, Tagged>[]; kind: Edge<Tagged, Tagged>["kind"] } }
export type Entry<S> = { readonly state: S } & Path

/** Reject union arguments where a single literal tag or name is required for sound narrowing. */
export type Single<K, All = K> = K extends unknown ? ([All] extends [K] ? K : never) : never

export type Bind = (
  state: Tagged,
  options: {
    send: (event: Tagged, route?: import("./graph.js").Target) => unknown
    internal?: Set<string>
  },
) => object

export interface Model<
  S extends Tagged,
  E extends Tagged,
  out O extends Tagged = never,
  out R = never,
> {
  readonly initial: S
  readonly [startup]?: () => Entry<S>
  readonly states: readonly S["_tag"][]
  readonly edges: readonly Edge<S, E>[]
  readonly attempt: (state: Input<S>, event: Input<E>) => Step<S, O, R>
}

export interface Readable<out S extends Tagged> {
  readonly get: () => S
  readonly subscribe: (listener: (state: S) => void) => () => void
}

/** Shorthand for a union of tagged records. Use void for a case with no fields. */
export type Cases<T> = {
  [K in keyof T & string]: { readonly _tag: K } & (T[K] extends void ? unknown : Readonly<T[K]>)
}[keyof T & string]

export function tagged<U extends Tagged>(input: Input<U>): U {
  // Bare<U> proves that the tag alone satisfies this member of U.
  const event: Tagged = typeof input === "string" ? { _tag: input } : input
  return event as U
}

export function membership(tags: readonly string[]) {
  return Object.freeze({
    tags: Object.freeze(tags),
    matches: (state: Tagged) => tags.includes(state._tag),
  })
}

export type StateOf<M> =
  M extends Readable<infer S>
    ? S
    : M extends { readonly attempt: (state: infer S, event: never) => unknown }
      ? Extract<S, Tagged>
      : never
export type EventOf<M> = M extends { readonly attempt: (...args: infer A) => unknown }
  ? A extends [unknown, infer E]
    ? Extract<E, Tagged>
    : A extends [infer E]
      ? Extract<E, Tagged>
      : never
  : never
type Outcome<M> = M extends { readonly attempt: (...args: never[]) => infer T } ? T : never
export type OutputOf<M> =
  Extract<Outcome<M>, { _tag: "accepted" }> extends { outputs: readonly (infer O)[] } ? O : never
type Reason<T> = T extends { readonly _tag: "refused"; readonly reason: infer R } ? R : never
export type ReasonOf<M> = Reason<Outcome<M>>

type Arms<S extends Tagged> = { readonly [K in S["_tag"]]: (state: Variant<S, K>) => unknown }

/** Exhaustive elimination of a state, event, output or any other tagged union. */
export function match<S extends Tagged, const A extends Arms<S>>(
  state: S,
  arms: A & Record<Exclude<keyof A, S["_tag"]>, never>,
): ReturnType<A[S["_tag"]]> {
  if (!Object.hasOwn(arms, state._tag)) throw new TypeError(`Missing handler for "${state._tag}"`)
  const handle = arms[state._tag as S["_tag"]] as (value: S) => ReturnType<A[S["_tag"]]>
  return handle(state)
}
