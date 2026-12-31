import type { Choice, Field, Spec, Provider } from "./activity.js"
import type { Fault, With, InputOf, Mapped, Key, Input } from "./borrow.js"
import { type Spec as LoanSpec, keyed, borrow, working } from "./lending.js"
import type { Needed } from "./resource.js"
import { implementation } from "./service.js"
import type { Request } from "./task.js"
import type { TaskScope } from "./work.js"

type RunSpec<S, V> = {
  readonly when?: (data: S) => boolean
  readonly key?: (data: S) => unknown
  readonly done: Choice<S, V>
  readonly fail: Choice<S, Fault>
  /**
   * What losing the resource does to a request in flight. By default it fails as `lost`, because sending
   * it again could apply it twice. Choose `restart` for a request that is safe to repeat. It keeps its runId.
   */
  readonly onLoss?: "fail" | "restart"
}

type Asking<V, I, V2> = (value: V, scope: TaskScope & With<I>) => PromiseLike<V2>
export type Running<N extends string, V, K> = {
  <S, V2, const D, const R, const F extends Field<S> = never>(
    run: Asking<V, InputOf<S, F>, V2>,
    spec: Mapped<S, V2, D> &
      Spec<Omit<RunSpec<S, V2>, "done"> & Key<K, InputOf<S, F>>, R> &
      Input<S, F>,
  ): Request<S, V2, R & Provider<{ bound: true; failure: Fault; needs: Needed<N, V, K> }>>
  <S, V2, const R, const F extends Field<S> = never>(
    run: Asking<V, InputOf<S, F>, V2>,
    spec: Spec<RunSpec<S, NoInfer<V2>> & Key<K, InputOf<S, F>>, R> & Input<S, F>,
  ): Request<S, V2, R & Provider<{ bound: true; failure: Fault; needs: Needed<N, V, K> }>>
}

type Runner = Pick<typeof import("./request.js"), "request" | "bindTask">

/** Wait for the resource and run a request for this visit. */
export function resourceRun(name: string, { request, bindTask }: Runner) {
  return (work: unknown, spec: LoanSpec): unknown => {
    const { at, onLoss = "fail" } = spec
    // A write that cannot be retried must finish, even when nobody looks.
    const onUnsubscribe = onLoss === "fail" ? "finish" : "cancel"
    return request(
      { ...keyed(spec), onUnsubscribe },
      {
        bind: borrow(bindTask, { work: working(work) }),
        service: { needs: { name, at, onLoss }, [implementation]: work },
      },
    )
  }
}
