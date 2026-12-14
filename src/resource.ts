import {
  request,
  takeTask,
  select,
  type Bindings,
  type Choice,
  type Provider,
  type Request,
  type TaskPlan,
} from "./activity.js"
import type { Runner } from "./work.js"

type Settings<S, R> = {
  readonly input?: Exclude<keyof S & string, "_tag">
  readonly key?: (state: S) => unknown
  readonly done: Choice<S, R>
  readonly fail: Choice<S, unknown>
}
type Declare<R> = <S, const C extends Settings<S, R>>(
  spec: C & Record<Exclude<keyof C, keyof Settings<S, R>>, never>,
) => Request<S, R, C & Provider<{ release: R }>>

/** An acquired receipt remains owned until its activation ends. Retry only the failed release. */
export class ReleaseFailed extends Error {
  readonly _tag = "ReleaseFailed"
  override readonly name = "ReleaseFailed"
  readonly receipt: unknown
  readonly resource: string
  readonly retry: () => void
  constructor(resource: string, details: { receipt: unknown; cause: unknown; retry: () => void }) {
    super("Could not release " + resource, { cause: details.cause })
    this.receipt = details.receipt
    this.resource = resource
    this.retry = details.retry
  }
}

/** Bind acquisition as tasks[name] and compensation as tasks[name + ".release"]. */
export function resource<R>(): Declare<R>
export function resource(): unknown {
  function bind(this: TaskPlan, { services, control }: Bindings): Runner {
    const { name, done, fail, release, input } = this
    const acquire = control ? undefined : takeTask(services, name)
    const refund = control ? undefined : takeTask(services, release!)
    // Streams stay live after the acquisition reply, including a stay in the owner.
    const { onUnsubscribe: _, ...owner } = this
    return {
      ...owner,
      run(state, { signal, send, parent }) {
        const arg = input === undefined ? state : select(state, input)
        function acquired(receipt: unknown) {
          function releaseReceipt() {
            const independent = new AbortController().signal
            let failed = false
            function reject(cause: unknown) {
              failed = true
              parent.report(
                new ReleaseFailed(name, {
                  receipt,
                  cause,
                  retry() {
                    if (!failed) return
                    failed = false
                    releaseReceipt()
                  },
                }),
              )
            }
            if (control)
              control.task({
                name: release!,
                input: receipt,
                signal: independent,
                resolve: () => {},
                reject,
              })
            else {
              async function compensate() {
                try {
                  await refund!(receipt, { signal: independent })
                } catch (cause) {
                  reject(cause)
                }
              }
              void compensate()
            }
          }
          if (signal.aborted) return releaseReceipt()
          signal.addEventListener("abort", releaseReceipt, { once: true })
          const event = { _tag: done, value: receipt }
          send(event)
        }
        function reject(error: unknown) {
          if (signal.aborted) return
          const event = { _tag: fail, error }
          send(event)
        }
        if (control)
          return control.task({ name, input: arg, signal, resolve: acquired, reject, detached: true })
        async function invoke() {
          let receipt: unknown
          try {
            receipt = await acquire!(arg, { signal })
          } catch (error) {
            return reject(error)
          }
          acquired(receipt)
        }
        void invoke().catch(parent.report)
      },
    }
  }
  return (spec: object) => request(spec, { bind, release: true })
}
