import { invalid, type Status } from "./model.js"

type MissingCases<K extends PropertyKey> = { readonly [S in K]: object }
type Returns<A> = ReturnType<Extract<A[keyof A], (...args: never[]) => unknown>>

// Callback parameters come from the receiver. They never widen its variants.
type Choices<V> = {
  [K in keyof V]?: K extends "otherwise" ? unknown : (value: NoInfer<V[K]>) => unknown
} & { otherwise?: unknown }

type Cases<T extends Status> = { [V in T as V["status"]]: V }
type Otherwise<T, D extends string, K extends string> = {
  otherwise: (rest: Exclude<T, Record<D, Exclude<K, "otherwise">>>) => unknown
}
type Known<V, K extends string, A> = A &
  Record<K, object> &
  Record<Exclude<K, keyof V | "otherwise">, never>

// Infer the written keys before checking callback bodies. The fallback handles
// every omitted variant, including a real state named "otherwise".
type Match<T extends Record<D, string>, V, D extends string, K extends string, A> = [A] extends [never]
  ? Choices<V> & ("otherwise" extends K ? Otherwise<T, D, K> : unknown)
  : "otherwise" extends K
    ? Known<V, K, A> & Otherwise<T, D, K>
    : [Exclude<T[D], K>] extends [never]
      ? Known<V, K, A>
      : MissingCases<Exclude<T[D], K>>

/** Match a live send or a task outcome by status. */
export interface Matched {
  match<T extends Status, K extends string, const A extends Choices<Cases<T>> = never>(
    this: T,
    arms: Match<T, Cases<T>, "status", K, A>,
  ): Returns<A>
}

/** Match the current view by state. The otherwise handler receives every omitted state. */
export interface StateMatch<V> {
  match<T extends { state: string }, K extends string, const A extends Choices<V> = never>(
    this: T,
    arms: Match<T, V, "state", K, A>,
  ): Returns<A>
}

type Handlers = Record<string, (value: unknown) => unknown>
// Sends may have both a status and a state. Views only have a state.
export function match(
  this: Status | { readonly state: string; readonly status?: never },
  arms: Handlers,
) {
  const key = this.status ?? this.state
  const arm = Object.hasOwn(arms, key) ? arms[key] : Object.hasOwn(arms, "otherwise") && arms.otherwise
  if (!arm) invalid(`Missing handler for "${key}"`)
  return arm(this)
}
