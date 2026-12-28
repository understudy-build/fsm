import {
  invoke,
  lifetime,
  request,
  select,
  takeTask,
  type Bindings,
  type Choice,
  type Field,
  type Provider,
  type Request,
  type TaskPlan,
} from "./activity.js"
import { stay, to } from "./edge.js"
import { invalid, message } from "./model.js"
import type { Runner } from "./work.js"

type Id = string | number
type IdField<S> = { [K in Field<S>]: S[K] extends readonly Id[] ? K : never }[Field<S>]
type Items<S> = IdField<S> | readonly Id[] | ((data: S) => readonly Id[])
type IdOf<S, I> = I extends (data: never) => readonly (infer K)[]
  ? K
  : (I extends keyof S ? S[I] : I) extends readonly (infer K)[]
    ? K
    : never
export type Item<K, V> = { readonly id: K; readonly value: V }
export type BatchFailure<K> = { readonly id: K; readonly cause: unknown }
type Spec<S, K, V> = {
  readonly done: Choice<S, readonly Item<K, V>[]>
  readonly fail: Choice<S, BatchFailure<K>>
}
type Batch<S, K, V, C> = Request<
  S,
  readonly Item<K, V>[],
  C & Provider<{ item: K; result: V; failure: BatchFailure<K> }>
>
// A callback gives TypeScript the selector's return type before it checks nested mappers.
type Routes = { to: typeof to; stay: typeof stay }
type Options<C> = C | ((routes: Routes) => C)
type Exact<C> = Record<Exclude<keyof C, "done" | "fail">, never>
type Declare<V> = <S, const I extends Items<S>, const C extends Spec<S, IdOf<S, I>, V> & Exact<C>>(
  ids: I,
  options: Options<C>,
) => Batch<S, IdOf<S, I>, V, C>

/** Start one operation per distinct ID. Reply in selection order or fail on the first rejection. */
export function batch<V>(): Declare<V>
export function batch<
  S,
  const I extends Items<S>,
  const C extends Spec<S, IdOf<S, I>, unknown> & Exact<C>,
>(ids: I, options: Options<C>): Batch<S, IdOf<S, I>, unknown, C>
export function batch(
  ids?: string | readonly Id[] | ((data: unknown) => readonly Id[]),
  options?: object,
): unknown {
  if (ids === undefined) return batch
  function distinct(input: unknown): Id[] {
    if (!Array.isArray(input)) invalid("Expected an array of batch IDs")
    const values = Array.from(input)
    if (
      values.some((id) => typeof id !== "string" && !Number.isSafeInteger(id)) ||
      new Set(values).size !== values.length
    )
      invalid("Expected distinct string or integer batch IDs")
    return values
  }
  const read = typeof ids === "string" ? (data: unknown) => select(data, ids) : ids
  const fixed = typeof read === "function" ? undefined : distinct(read)
  const key = typeof read === "function" ? (data: unknown) => distinct(read(data)) : undefined
  function bind(this: TaskPlan, { services, control }: Bindings): Runner {
    const { name, done, fail } = this
    const service = control ? undefined : takeTask(services, this)
    return {
      ...lifetime(this),
      taskName: name,
      key: this.key,
      when: this.when,
      onUnsubscribe: this.onUnsubscribe,
      same(before, after) {
        return (
          before === after ||
          (Array.isArray(before) &&
            Array.isArray(after) &&
            before.length === after.length &&
            before.every((id, i) => id === after[i]))
        )
      },
      run(_, { signal, send, parent, key }) {
        const items = fixed ?? (key as Id[])
        const results: Item<Id, unknown>[] = []
        let remaining = items.length
        const group = new AbortController()
        const current = group.signal
        // Only the visit owns this listener. Using the group's signal to remove it can
        // keep discarded simulations alive until the group aborts.
        signal.addEventListener("abort", () => group.abort(signal.reason), { once: true })
        const finish = () => send(message(done, results))
        if (!remaining) return finish()
        for (const [index, id] of items.entries()) {
          if (current.aborted) break
          function resolve(value: unknown) {
            if (current.aborted) return
            results[index] = { id, value }
            if (!--remaining) finish()
          }
          function reject(cause: unknown) {
            if (current.aborted) return
            group.abort()
            send(message(fail, { id, cause }))
          }
          if (control) control.task({ name, item: id, input: id, signal: current, resolve, reject })
          else
            void invoke(() => service!(id, { id, signal: current }), resolve, reject).catch(
              parent.report,
            )
        }
      },
    }
  }
  const routes = typeof options === "function" ? options({ to, stay }) : options
  return request({ ...routes, key }, { bind })
}
