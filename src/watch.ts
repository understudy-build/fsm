import {
  select,
  type Choice,
  type Field,
  type Match,
  type Provider,
  type Spec,
} from "./activity.js"
import type { Key } from "./actor.js"
import type { BatchFailure, Item } from "./batch.js"
import { isResource, loan } from "./borrow.js"
import type { DataType } from "./data.js"
import type { expand } from "./graph.js"
import { bind, type IsVoid } from "./model.js"
import type { Resource } from "./resource.js"
import type { Watching } from "./resourceWatch.js"
import { type KeyedWatchKeys, type KeyedWatchSpec, stream, bindWatch } from "./stream.js"

type KeyField<S> = {
  [K in Field<S>]: S[K] extends Iterable<Key> ? K : never
}[Field<S>]
type KeysArg<S> = KeyField<S> | ((data: S) => Iterable<Key>)
type KeyOf<S, I> = I extends (data: never) => Iterable<infer K extends Key>
  ? K
  : I extends keyof S
    ? S[I] extends Iterable<infer K extends Key>
      ? K
      : never
    : never

type WatchSpec<S, V> = {
  readonly when?: (data: S) => boolean
  readonly key?: (data: S) => unknown
  readonly input?: keyof S & string
  readonly fail?: Choice<S, unknown>
} & (
  | { readonly each?: Choice<S, V>; readonly by?: never; readonly match?: never }
  | ({ readonly each?: never } & Match<S, V>)
)
type Exact<R> = Record<Exclude<keyof R, KeyedWatchKeys>, never>

export interface Stream<S, V, R = unknown> {
  readonly [expand]: (context: never) => void
  readonly kind: "watch"
  readonly spec: R
  readonly value?: (source: S) => V
}

type HasEachOf<R> = R extends { readonly each: unknown } | { readonly match: unknown }
  ? true
  : false
type HasFailOf<R> = R extends { readonly fail: unknown } ? true : false

type Declare<V> = {
  <S, const R>(
    spec: Spec<WatchSpec<S, V>, R>,
  ): Stream<
    S,
    V,
    R &
      Provider<{
        watch: true
        value: V
        each: HasEachOf<R>
        fail: HasFailOf<R>
        key: never
        failure: unknown
      }>
  >
  <S, const I extends KeysArg<S>, const R>(
    keys: I,
    spec: Spec<KeyedWatchSpec<S, KeyOf<S, I>, V>, R> & Exact<R>,
  ): Stream<
    S,
    Item<KeyOf<S, I>, V>,
    R &
      Provider<{
        watch: true
        value: V
        each: HasEachOf<R>
        fail: HasFailOf<R>
        key: KeyOf<S, I>
        failure: BatchFailure<KeyOf<S, I>>
      }>
  >
}

type WatchCleanup = void | (() => void)
export type WatchChannel<S, V, HasEach extends boolean, HasFail extends boolean, K = never> = {
  readonly signal: AbortSignal
  /** Read the latest data of the state, even after stay updates. */
  readonly get: () => S
} & ([K] extends [never] ? {} : { readonly id: K }) &
  (HasEach extends true
    ? {
        readonly push: IsVoid<HasEach, V> extends true ? () => void : (value: V) => void
        readonly after: IsVoid<HasEach, V> extends true
          ? (ms: number) => () => void
          : (ms: number, value: V) => () => void
      }
    : {}) &
  (HasFail extends true ? { readonly fail: (error: unknown) => void } : {})

export type WatchRunner<S, I, V, HasEach extends boolean, HasFail extends boolean, K = never> = (
  input: I,
  channel: WatchChannel<S, V, HasEach, HasFail, K>,
) => WatchCleanup | PromiseLike<WatchCleanup>

/** Subscribe while this state is active and resubscribe when the resource is replaced. */
export function watch<N extends string, V, K, Value = void>(
  source: Resource<N, V, K>,
  event?: DataType<Value>,
): Watching<N, V, K, Value>
/** Declare a long-lived stream, subscription, or lifecycle effect in the machine table. */
export function watch<V = void>(): Declare<V>
export function watch<S, const R>(
  spec: Spec<WatchSpec<S, void>, R>,
): Stream<
  S,
  void,
  R &
    Provider<{
      watch: true
      value: void
      each: HasEachOf<R>
      fail: HasFailOf<R>
      key: never
      failure: unknown
    }>
>
export function watch<S, const I extends KeysArg<S>, const R>(
  keys: I,
  spec: Spec<KeyedWatchSpec<S, KeyOf<S, I>, void>, R> & Exact<R>,
): Stream<
  S,
  Item<KeyOf<S, I>, void>,
  R &
    Provider<{
      watch: true
      value: void
      each: HasEachOf<R>
      fail: HasFailOf<R>
      key: KeyOf<S, I>
      failure: BatchFailure<KeyOf<S, I>>
    }>
>
export function watch(first?: unknown, second?: unknown): unknown {
  if (isResource(first)) return first[loan].watch(first.name, { stream, bindWatch })
  if (first === undefined) return watch
  const keyed = typeof first === "string" || typeof first === "function"
  const keys =
    typeof first === "string"
      ? (data: unknown) => select(data, first) as Iterable<Key>
      : typeof first === "function"
        ? (first as (data: unknown) => Iterable<Key>)
        : undefined
  return stream(keyed ? second : first, { keys, [bind]: bindWatch })
}

export type { Watches, WatchesOf } from "./work.js"
export type { WatchOf } from "./derive.js"
