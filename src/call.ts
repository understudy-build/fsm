import type { Spec, Provider } from "./activity.js"
import { ask, bindCall, line } from "./ask.js"
import { isResource, loan, type CallFault, type Mapped, type CallSpec } from "./borrow.js"
import type { expand } from "./graph.js"
import type { Resource } from "./resource.js"
import type { Calling } from "./resourceCall.js"
import type { TaskScope } from "./work.js"

type Failed<I> = Extract<CallFault<I>, { readonly kind: "failed" }>

/** A one-off effect that a step starts with `f.start`. */
export interface Call<in S, in I, out V, out R = unknown> {
  readonly [expand]: (context: never) => void
  readonly kind: "call"
  readonly spec: R
  readonly source?: (state: S) => void
  readonly takes?: (input: I) => void
  readonly result?: () => V
}

type Doing<I, V> = (input: I, scope: TaskScope) => V | PromiseLike<V>

/** Start one call on the current resource when a step requests it with f.start. */
export function call<N extends string, V, K>(source: Resource<N, V, K>): Calling<N, V, K>
export function call<S, I, V>(run: Doing<I, V>): Call<S, I, V, {}>
export function call<S, I, V, const D, const R>(
  run: Doing<I, V>,
  spec: Mapped<S, V, D> & Spec<Omit<CallSpec<S, NoInfer<I>, V, Failed<NoInfer<I>>>, "done">, R>,
): Call<S, I, V, R & Provider<{ failure: Failed<I> }>>
export function call<S, I, V, const R>(
  run: Doing<I, V>,
  spec: Spec<CallSpec<S, NoInfer<I>, NoInfer<V>, Failed<NoInfer<I>>>, R>,
): Call<S, I, V, R & Provider<{ failure: Failed<I> }>>
export function call(run: unknown, spec?: unknown): unknown {
  if (isResource(run)) return run[loan].call(run.name, { ask, bindCall, line })
  return ask(run, { spec })
}
