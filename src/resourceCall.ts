import type { Provider, Spec } from "./activity.js"
import { type Asked, ask, bindCall, line } from "./ask.js"
import type { With, CallFault, CallSpec, Key, Mapped } from "./borrow.js"
import type { Call } from "./call.js"
import type { DataType } from "./data.js"
import { stands, miss, type Spec as LoanSpec, borrow, working } from "./lending.js"
import { bind } from "./model.js"
import type { Resource, Needed } from "./resource.js"
import type { TaskScope } from "./work.js"

type Acting<V, I, V2> = (value: V, scope: TaskScope & With<NoInfer<I>>) => V2 | PromiseLike<V2>
/** A call that ignores an absent resource never fails as `unavailable`. */
type Missed<I, U> = [U] extends [never]
  ? CallFault<I>
  : Exclude<CallFault<I>, { readonly kind: "unavailable" }>
type Moment<S, I, V, K, U> = CallSpec<S, I, V, Missed<I, U>> & {
  /** Whether the data still asks for this when the call is about to run. If not, nothing happens. */
  readonly when?: (data: S) => boolean
} & Key<K, I>
type Asks<I, U> = {
  /** What a step gives to the call, as `f.data<T>`. Without it, a step starts the call by name alone. */
  readonly input?: DataType<I>
  /** Drop the call when nothing is there, instead of failing. */
  readonly unavailable?: U
}
type Calling<N extends string, V, K> = {
  <S, V2>(
    run: [K] extends [never] ? Acting<V, undefined, V2> : never,
  ): Call<S, undefined, V2, Provider<{ failure: CallFault<undefined>; needs: Needed<N, V, K> }>>
  <S, V2, const D, const R, I = undefined, const U extends "ignore" = never>(
    run: Acting<V, I, V2>,
    spec: Mapped<S, V2, D> & Spec<Omit<Moment<S, NoInfer<I>, V2, K, U>, "done">, R> & Asks<I, U>,
  ): Call<S, I, V2, R & Provider<{ failure: Missed<I, U>; needs: Needed<N, V, K> }>>
  <S, V2, const R, I = undefined, const U extends "ignore" = never>(
    run: Acting<V, I, V2>,
    spec: Spec<Moment<S, NoInfer<I>, NoInfer<V2>, K, U>, R> & Asks<I, U>,
  ): Call<S, I, V2, R & Provider<{ failure: Missed<I, U>; needs: Needed<N, V, K> }>>
}
/** Give up on a call that nobody can start. */
const giveUp: Asked = (run, { host, scheduler: { replies } }) => {
  try {
    if (stands(run, host)) miss(run, { host, replies, why: "Nobody runs the actor of" })
  } catch (cause) {
    run.done = true
    host.report(cause)
  }
}

/** Declare a one-off effect of a state. It starts when a step asks, instead of when the state is entered. */
export function resourceCall<N extends string, V, K>(source: Resource<N, V, K>): Calling<N, V, K>
export function resourceCall({ name }: Resource<string, unknown, unknown>): unknown {
  return (work: unknown, spec: LoanSpec = {}): unknown => {
    const { at, when, unavailable } = spec
    return ask(work, {
      spec,
      binding: {
        needs: { name, at, when, unavailable },
        asked: giveUp,
        [bind]: borrow(bindCall, { work: working(work), order: line }),
      },
    })
  }
}
