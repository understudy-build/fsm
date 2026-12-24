import {
  invoke,
  lifetime,
  request,
  takeTask,
  select,
  type Bindings,
  type Choice,
  type Provider,
  type Request,
  type Spec,
  type TaskPlan,
} from "./activity.js"
import { message } from "./model.js"
import type { Runner } from "./work.js"

type Settings<S, R> = {
  readonly input?: keyof S & string
  readonly key?: (data: S) => unknown
  readonly done: Choice<S, R>
  readonly fail: Choice<S, unknown>
}
type Declare<R> = <S, const C>(
  spec: Spec<Settings<S, R>, C> & Record<Exclude<keyof C, keyof Settings<S, R>>, never>,
) => Request<S, R, C & Provider<{ release: R }>>

/** An acquired receipt remains owned until its activation ends. Retry only the failed release. */
export class ReleaseFailed extends Error {
  override readonly name = "ReleaseFailed"
  declare readonly receipt: unknown
  declare readonly resource: string
  declare readonly retry: () => void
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
    const acquire = control ? undefined : takeTask(services, this)
    const refund = control ? undefined : takeTask(services, { name: release! })
    // Streams stay live after the acquisition reply, including a stay in the owner.
    return {
      ...lifetime(this),
      taskName: name,
      key: this.key,
      when: this.when,
      run(data, { signal, send, parent }) {
        const read = () => (input === undefined ? data : select(data, input))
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
            else
              void invoke(
                () => refund!(receipt, { signal: independent }),
                () => {},
                reject,
              )
          }
          if (signal.aborted) return releaseReceipt()
          signal.addEventListener("abort", releaseReceipt, { once: true })
          send(message(done, receipt))
        }
        function reject(error: unknown) {
          if (!signal.aborted) send(message(fail, error))
        }
        if (control)
          return control.task({
            name,
            input: read(),
            signal,
            resolve: acquired,
            reject,
            detached: true,
          })
        void invoke(() => acquire!(read(), { signal }), acquired, reject).catch(parent.report)
      },
    }
  }
  return (spec: object) => request(spec, { bind, release: true })
}
