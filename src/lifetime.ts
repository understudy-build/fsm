import type { Bindings, Plan, Services } from "./activity.js"
import type { Clock, Control, Notify, Runner } from "./work.js"
import {
  bind,
  cancelled,
  stopped,
  deferred,
  rawBrowser,
  invalid,
  trail,
  type Entry,
  type Path,
  type Tagged,
} from "./model.js"
import type { Handles, Node } from "./tree.js"

declare const process: { env: { NODE_ENV?: string } }

type Visit = {
  key: unknown
  controller?: AbortController
  outcome?: ReturnType<typeof deferred> | undefined
  status?: Runner["onUnsubscribe"] | "spent"
}
// A visit can start or continue. A null entry means the guard declined it.
// An absent job has no owner in the committed state, including child exits.
export type Selection = Map<Runner, Visit | null>
type Settings = Services & {
  clock?: Clock | undefined
  restore?: Node | undefined
}
export type Reply = {
  outcome?: Visit["outcome"]
  event: Tagged
  accept: () => boolean
  commit?: (accepted: boolean) => void
}
export type Owner = {
  terminal: (state: Tagged) => boolean
  retain: (state: Tagged, live: ReadonlyMap<Runner, Visit>) => Selection | undefined
  commit: (state: Tagged) => void
}
export type Host = {
  owner: Owner | undefined
  entry: Entry<Tagged>
  opts: Settings | undefined
  handles: Handles
  session: typeof import("./actor.js").session
  control: Control | undefined
  report: (cause: unknown) => void
  notify: Notify
  get: () => Tagged
  send: (reply: Reply) => void
  internal: ReadonlySet<string>
  queue: ReadonlySet<unknown>
  listeners: ReadonlySet<unknown>
}
type Exit =
  | { kind: "pause"; state: Tagged }
  | { kind: "stop"; state: Tagged }
  | { kind: "enter" | "stay"; state: Tagged }
export type Work = {
  start(state: Tagged, index?: number): void
  interrupt(): void
  release(
    step: Exit & Path,
    mail?: { event: Tagged; request?: import("./request.js").Call | undefined },
  ): () => void
}

// A task, timer or watch installs the scheduler. Child-only trees need none of it.
export function manage(plans: readonly Exclude<Plan, { kind: "child" }>[], host: Host): Work {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const { opts, control, report, notify, get, internal, listeners, queue } = host
  const services = new Map<string, unknown>(Object.entries(opts?.tasks ?? {}))
  const watches = new Map<string, unknown>(Object.entries(opts?.watch ?? {}))
  if (!production && opts?.children && Object.keys(opts.children).length)
    invalid("Unknown child binding")
  const live = new Map<Runner, Visit>()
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

  // Evaluate guards and keys before revoking any visit. Both startup and
  // promise settlement consume this selection, even after automatic edges.
  let selection: Selection | undefined
  function select(state: Tagged): Selection {
    const next: Selection = new Map()
    // No work enters a child exit. Shared visits that still own the row
    // close with the child after its final output, without reselecting keys.
    const retained = host.owner?.retain(state, live)
    if (retained) return retained
    for (const job of jobs) {
      if (job.keep ? !job.keep(state._tag) : job.state !== state._tag) continue
      next.set(job, job.when && !job.when(state) ? null : { key: job.key?.(state) })
    }
    return next
  }

  const ready = () => listeners.size > 0 && !queue.size
  function begin(job: Runner) {
    const candidate = selection?.get(job)
    if (!candidate || !ready()) return
    const state = get()
    const name = job.taskName
    const visit = live.get(job) ?? candidate
    if (visit.controller) {
      job.sync?.(state, candidate.key)
      return
    }
    visit.controller = new AbortController()
    visit.status = job.onUnsubscribe
    if (job.keep && name != null) visit.outcome ??= deferred()
    live.set(job, visit)
    const current = () => live.get(job) === visit
    // Mail can wait behind a key change or cancellation. Only one delivery
    // consumes a task or timer, while streams and progress can send many times.
    try {
      job.run(state, {
        key: visit.key,
        signal: visit.controller.signal,
        parent,
        current,
        ready,
        send(event: Tagged & { value?: unknown; error?: unknown }, { stream, guard } = {}) {
          if (current())
            host.send({
              event,
              outcome: stream ? undefined : visit.outcome,
              accept() {
                if (!current() || visit.status === "spent" || guard?.() === false) return false
                if (!stream) {
                  if (visit.status) visit.status = "spent"
                  // Completing the service and accepting its transition are independent.
                  visit.outcome?.complete(
                    event._tag === name + ".done"
                      ? { _tag: "done", value: event.value }
                      : { _tag: "failed", error: event.error },
                  )
                  if (!job.keep) visit.outcome = undefined
                }
                return true
              },
            })
        },
      })
    } catch (cause) {
      if (current()) report(cause)
    }
  }

  return {
    start(state: Tagged, index?: number) {
      selection ??= select(state)
      for (const job of index == null ? jobs : [jobs[index]!]) begin(job)
    },
    interrupt() {
      for (const [job, visit] of live) {
        if (visit.controller) continue
        live.delete(job)
        visit.outcome?.complete(cancelled)
      }
    },
    release({ kind, state: next, [trail]: chain }, mail) {
      const { event, request } = mail ?? {}
      const selected = event && select(next)
      const aborts: (() => void)[] = []
      // Revoke every scope before firing any abort listener. Listeners can resubscribe.
      for (const [job, visit] of live) {
        const { keep } = job
        const candidate = selected?.get(job)
        const leaving =
          kind === "pause"
            ? !visit.status || visit.status === "cancel"
            : !candidate ||
              (keep ? chain?.path.some(({ from }) => !keep(from)) : kind === "enter") ||
              (job.debounce && event && !internal.has(event._tag)) ||
              !(job.same ?? Object.is)(visit.key, candidate.key)
        const cleanup = job.reconcile?.(leaving ? undefined : candidate?.key)
        if (cleanup) aborts.push(cleanup)
        if (leaving) {
          live.delete(job)
          aborts.push(() => {
            visit.outcome?.complete(kind === "stop" ? stopped : cancelled)
            visit.controller?.abort()
          })
        }
      }
      // Reserve the selected key before a subscriber can enqueue another edit.
      if (request && listeners.size) {
        for (const job of jobs) {
          const task = job.taskName != null && request.jobs[job.taskName]
          if (!task) continue
          const candidate = selected?.get(job)
          const active = live.get(job)
          if (!candidate) task.complete(candidate === null ? { _tag: "skipped" } : cancelled)
          else if (active) task.complete(active.outcome!.promise)
          else live.set(job, { key: candidate.key, outcome: task })
        }
      }
      selection = selected
      return () => aborts.forEach((abort) => abort())
    },
  }
}
