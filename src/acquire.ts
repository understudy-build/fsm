import { select, type Choice, type Provider, type Spec, type TaskPlan } from "./activity.js"
import { idOf } from "./id.js"
import { message } from "./model.js"
import { request } from "./request.js"
import { invoke, takeTask } from "./service.js"
import type { Request } from "./task.js"
import type { Host, Launcher } from "./work.js"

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
export function acquire<R>(): Declare<R>
export function acquire(): unknown {
  function bind(this: TaskPlan, host: Host): Launcher {
    const { control, report } = host
    const { name, done, fail, release, input } = this
    const acquire = control ? undefined : takeTask(host, this)
    const refund = control ? undefined : takeTask(host, { name: release! })
    return (data, { run, signal, send }) => {
      const runId = idOf(run)
      const read = () => (input === undefined ? data : select(data, input))
      function acquired(receipt: unknown) {
        function releaseReceipt() {
          const independent = new AbortController().signal
          let failed = false
          function reject(cause: unknown) {
            failed = true
            report(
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
              () => refund!(receipt, { signal: independent, runId }),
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
      void invoke(() => acquire!(read(), { signal, runId }), acquired, reject).catch(report)
    }
  }
  return (spec: object) => request(spec, { bind, release: true })
}
