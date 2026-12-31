import type { Choice, Provider, Field, Spec } from "./activity.js"
import type { With, InputOf, Key, Input } from "./borrow.js"
import type { DataType } from "./data.js"
import { type Spec as LoanSpec, keyed, borrow, working } from "./lending.js"
import { bind } from "./model.js"
import type { Needed, Resource } from "./resource.js"
import { stream, bindWatch } from "./stream.js"
import type { Stream, WatchChannel } from "./watch.js"

type WatchSpec<S> = {
  readonly when?: (data: S) => boolean
  readonly key?: (data: S) => unknown
  /** Without it, a failure goes to `onError`. */
  readonly fail?: Choice<S, unknown>
}
type Cleanup = void | (() => void)
type Watched<S, Value, R, HasEach extends boolean, Needs> = Stream<
  S,
  Value,
  R &
    Provider<{
      watch: true
      bound: true
      value: Value
      each: HasEach
      fail: R extends { readonly fail: unknown } ? true : false
      key: never
      failure: unknown
      needs: Needs
    }>
>
type Hearing<N extends string, V, K, Value> = <S, const R, const F extends Field<S> = never>(
  run: (
    value: V,
    channel: WatchChannel<S, Value, true, true> & With<InputOf<S, F>>,
  ) => Cleanup | PromiseLike<Cleanup>,
  spec: Spec<WatchSpec<S> & { readonly each: Choice<S, Value> } & Key<K, InputOf<S, F>>, R> &
    Input<S, F>,
) => Watched<S, Value, R, true, Needed<N, V, K>>
type Holding<N extends string, V, K> = <S, const R, const F extends Field<S> = never>(
  run: (
    value: V,
    channel: WatchChannel<S, void, false, true> & With<InputOf<S, F>>,
  ) => Cleanup | PromiseLike<Cleanup>,
  spec: Spec<WatchSpec<S> & { readonly each?: never } & Key<K, InputOf<S, F>>, R> & Input<S, F>,
) => Watched<S, void, R, false, Needed<N, V, K>>

/** Keep a subscription while this state and the resource are both present. */
export function resourceWatch<N extends string, V, K, Value = void>(
  source: Resource<N, V, K>,
  event?: DataType<Value>,
): Hearing<N, V, K, Value> & ([Value] extends [void] ? Holding<N, V, K> : unknown)
export function resourceWatch({ name }: Resource<string, unknown, unknown>): unknown {
  return (work: unknown, spec: LoanSpec): unknown =>
    stream(keyed(spec), {
      needs: { name, at: spec.at },
      [bind]: borrow(bindWatch, { work: working(work) }),
    })
}
