import type { DataType } from "./data.js"

/** One thing that the machine names and its owner lends. */
export type Needed<N = string, V = unknown, K = unknown> = {
  readonly name: N
  readonly value: V
  readonly key: K
}

declare const token: unique symbol

/**
 * Something that a machine works with and never owns, such as a connection or a node on the page. Work
 * receives it first. All that the machine brings follows in a second argument.
 */
export interface Resource<N extends string, V, K = never> {
  readonly name: N
  readonly [token]: { readonly value: V; readonly key: K }
}

/**
 * Name something that the owner of the actor lends under `resources`. Declare several under one name with
 * `{ key: f.data<Key>, value: f.data<Value> }`, and let each piece of work say which with `at`.
 */
export function resource<const N extends string, V>(name: N, type: DataType<V>): Resource<N, V>
export function resource<const N extends string, V, K>(
  name: N,
  type: { readonly key: DataType<K>; readonly value: DataType<V> },
): Resource<N, V, K>
export function resource(name: string): unknown {
  return Object.freeze({ name })
}

export type { Fault, CallFault } from "./borrow.js"
