import type { Bindings, Plan, Services } from "./activity.js"
import type { Clock, Control, Notify, Runner } from "./work.js"
import {
  bind,
  cancelled,
  stopped,
  deferred,
  fault,
  rawBrowser,
  invalid,
  trail,
  type Entry,
  type Path,
  type Receipt,
  type Event,
  type Snapshot,
} from "./model.js"
import { began, ended, late, settled } from "./journal.js"
import type { Handles, Node } from "./tree.js"

declare const process: { env: { NODE_ENV?: string } }

/** One run of a job. A job that a group owns outlasts a visit to one state. */
type Activation = {
  key: unknown
  controller?: AbortController
  outcome?: ReturnType<typeof deferred> | undefined
  status?: Runner["onUnsubscribe"] | "spent"
}
// An activation can start or continue. A null entry means the guard declined it.
// An absent job has no owner in the committed state, including child exits.
export type Selection = Map<Runner, Activation | null>
type Settings = Services & {
  clock?: Clock | undefined
  restore?: Node | undefined
}
export type Reply = {
  outcome?: Activation["outcome"]
  event: Event
  accept: () => boolean
  commit?: (step: { readonly status: string; readonly [fault]?: (report: Report) => void }) => void
}
export type Owner = {
  terminal: (state: Snapshot) => boolean
  retain: (state: Snapshot, live: ReadonlyMap<Runner, Activation>) => Selection | undefined
  commit: (state: Snapshot) => void
  report: Report
}
/** The machine handled a routed cause, even if it refused the reply. A missing listener is safe. */
export type Report = (cause: unknown, routed?: true) => void
export type Host = {
  owner: Owner | undefined
  entry: Entry<Snapshot>
  opts: Settings | undefined
  handles: Handles
  session: typeof import("./actor.js").session
  inbox: () => import("./send.js").Inbox
  receipt: Receipt
  control: Control | undefined
  report: Report
  notify: Notify
  get: () => Snapshot
  send: (reply: Reply) => void
  internal: ReadonlySet<string>
  queue: ReadonlySet<unknown>
  listeners: ReadonlySet<unknown>
}
type Exit = Snapshot & ({ kind: "pause" } | { kind: "stop" } | { kind: "enter" | "stay" })
// One transaction spanning every region that will run work after the commit.
// A region omitted from a plan has left, even if it moved on its way out.
export type Schedule = Map<Work, Selection>
export type Work = {
  prepare?(step: Exit & Path, schedule?: Schedule): void
  start(state: Snapshot, index?: number): void
  interrupt(): void
  release(
    step: Exit & Path,
    mail?: { event: Event; request?: import("./send.js").Call | undefined; schedule?: Schedule },
  ): () => void
}

// A task, timer or watch installs the scheduler. Child-only trees need none of it.
export function manage(plans: readonly Exclude<Plan, { members: unknown }>[], host: Host): Work {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const { opts, control, report, notify, get, internal, listeners, queue } = host
  const services = new Map<string, unknown>(Object.entries(opts?.tasks ?? {}))
  const watches = new Map<string, unknown>(Object.entries(opts?.watch ?? {}))
  if (!production && opts?.children && Object.keys(opts.children).length)
    invalid("Unknown child binding")
  const live = new Map<Runner, Activation>()
  const parent = {
    get,
    clock: opts?.clock,
    report,
    notify,
  }
  const bindings: Bindings = { parent, services, watches, control }
  const jobs = plans.map((plan) => plan[bind](bindings))
  if (!production && services.size) invalid("Unknown task binding")
  if (!production && watches.size) invalid("Unknown watch binding")

  // Evaluate guards and keys before revoking any activation. Both startup and
  // promise settlement consume this selection, even after automatic edges.
  let selection: Selection | undefined
  function select(state: Snapshot): Selection {
    const next: Selection = new Map()
    // No work enters a child exit. Shared activations that still own the row
    // close with the child after its final output, without reselecting keys.
    const retained = host.owner?.retain(state, live)
    if (retained) return retained
    for (const job of jobs) {
      if (job.keep ? !job.keep(state.state) : job.state !== state.state) continue
      next.set(job, job.when && !job.when(state.data) ? null : { key: job.key?.(state.data) })
    }
    return next
  }

  const ready = () => listeners.size > 0 && !queue.size
  function begin(job: Runner) {
    const candidate = selection?.get(job)
    if (!candidate || !ready()) return
    const { data } = get()
    const name = job.taskName
    const activation = live.get(job) ?? candidate
    if (activation.controller) {
      job.sync?.(data, candidate.key)
      return
    }
    activation.controller = new AbortController()
    activation.status = job.onUnsubscribe
    if (name != null) activation.outcome ??= deferred(host.receipt)
    live.set(job, activation)
    if (!production) began(host.handles, plans[jobs.indexOf(job)]!, activation)
    const current = () => live.get(job) === activation
    // Mail can wait behind a key change or cancellation. Only one delivery
    // consumes a task or timer, while streams and progress can send many times.
    try {
      job.run(data, {
        key: activation.key,
        signal: activation.controller.signal,
        parent,
        current,
        ready,
        send(event: Event, { stream, guard } = {}) {
          if (current())
            host.send({
              event,
              outcome: stream ? undefined : activation.outcome,
              commit(step) {
                step[fault]?.(report)
              },
              accept() {
                if (!current() || activation.status === "spent" || guard?.() === false) return false
                if (!stream) {
                  if (activation.status) activation.status = "spent"
                  if (!production) settled(host.handles, activation)
                  // Completing the service and accepting its transition are independent.
                  activation.outcome?.complete(
                    event.type === name + ".done"
                      ? { status: "done", value: event.data }
                      : { status: "failed", error: event.data },
                  )
                }
                // Every failure ends in the private reply that its declaration reserves.
                if (event.type.endsWith(".fail")) report(event.data, true)
                return true
              },
            })
          else if (!production && !stream) late(host.handles, event)
        },
      })
    } catch (cause) {
      if (current()) report(cause)
    }
  }

  return {
    prepare(state, schedule) {
      if (schedule) schedule.set(this, select(state))
      else selection ??= select(state)
    },
    start(state: Snapshot, index?: number) {
      selection ??= select(state)
      for (const job of index == null ? jobs : [jobs[index]!]) begin(job)
    },
    interrupt() {
      for (const [job, activation] of live) {
        if (activation.controller) continue
        live.delete(job)
        activation.outcome?.complete(cancelled)
      }
    },
    release(next, mail) {
      const { kind, [trail]: chain } = next
      const { event, request, schedule } = mail ?? {}
      const selected = schedule ? schedule.get(this) : event && select(next)
      const aborts: (() => void)[] = []
      // Revoke every scope before firing any abort listener. Listeners can resubscribe.
      for (const [job, activation] of live) {
        const { keep } = job
        const candidate = selected?.get(job)
        const leaving =
          kind === "pause"
            ? !activation.status || activation.status === "cancel"
            : !candidate ||
              (keep ? chain?.path.some(({ from }) => !keep(from)) : kind === "enter") ||
              (job.debounce && event && !internal.has(event.type)) ||
              !(job.same ?? Object.is)(activation.key, candidate.key)
        const cleanup = job.reconcile?.(leaving ? undefined : candidate?.key)
        if (cleanup) aborts.push(cleanup)
        if (leaving) {
          live.delete(job)
          if (!production) ended(host.handles, activation, kind)
          aborts.push(() => {
            activation.outcome?.complete(kind === "stop" ? stopped : cancelled)
            activation.controller?.abort()
          })
        }
      }
      // Reserve the selected key before a subscriber can enqueue another edit. Without a
      // subscriber the promise waits here for one, since the work will start then.
      if (request) {
        const landed = chain?.path[0]?.from ?? next.state
        for (const job of jobs) {
          const task = job.taskName != null && request.jobs[job.taskName]
          if (!task) continue
          const candidate = selected?.get(job)
          const active = live.get(job)
          // An automatic rule can leave the owner of a task before the task starts.
          const left = candidate === undefined && (job.keep?.(landed) ?? job.state === landed)
          if (!candidate) task.complete(left ? cancelled : { status: "skipped" })
          else if (active) task.complete(active.outcome!.promise)
          else live.set(job, { key: candidate.key, outcome: task })
        }
      }
      selection = selected
      return () => aborts.forEach((abort) => abort())
    },
  }
}
