import type { Bindings, Plan, Services } from "./activity.js"
import type { Clock, Control, Notify, Runner } from "./work.js"
import { invalid, trail, type Entry, type Path, type Tagged } from "./model.js"
import type { Handles, Node } from "./tree.js"

type Visit = {
  key: unknown
  controller: AbortController
  status: NonNullable<Runner["onUnsubscribe"]> | "spent" | "stream"
}
type Settings = Services & {
  clock?: Clock | undefined
  restore?: Node | undefined
}
export type Reply = {
  event: Tagged
  accept: () => boolean
  commit?: (accepted: boolean) => void
}
export type Owner = {
  terminal: (state: Tagged) => boolean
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
  release(step: Exit & Path, event?: Tagged): () => void
}

// A task, timer or watch installs the scheduler. Child-only trees need none of it.
export function manage(plans: readonly Plan[], host: Host): Work {
  const branch = plans.find((plan) => plan.kind === "child")
  if (branch) return branch.manage(plans, host)
  const { opts, control, report, notify, get, internal, listeners, queue } = host
  const services = new Map<string, unknown>(Object.entries(opts?.tasks ?? {}))
  const watches = new Map<string, unknown>(Object.entries(opts?.watch ?? {}))
  if (opts?.children && Object.keys(opts.children).length) invalid("Unknown child binding")
  const live = new Map<Runner, Visit>()
  const parent = {
    get,
    clock: opts?.clock,
    report,
    notify,
  }
  const bindings: Bindings = { parent, services, watches, control }
  const jobs = plans.filter((plan) => plan.kind !== "child").map((plan) => plan.bind(bindings))
  if (services.size) invalid("Unknown task binding")
  if (watches.size) invalid("Unknown watch binding")

  // Membership records the guard result even for a job without a restart key.
  // Compute both before commit, then reuse the selection when starting work.
  let keys: Map<Runner, unknown> | undefined
  function select(state: Tagged) {
    const next = new Map<Runner, unknown>()
    // No work enters a child exit. Shared visits that still own the row
    // close with the child after its final output, without reselecting keys.
    if (host.owner?.terminal(state)) {
      for (const [job, visit] of live) if (job.keep?.(state._tag)) next.set(job, visit.key)
      return next
    }
    for (const job of jobs) {
      if (job.keep ? !job.keep(state._tag) : job.state !== state._tag) continue
      if (!job.when || job.when(state)) next.set(job, job.key?.(state))
    }
    return next
  }

  function begin(job: Runner) {
    if (!listeners.size || queue.size || !keys?.has(job)) return
    const state = get()
    if (live.has(job)) {
      job.sync?.(state, keys.get(job))
      return
    }
    const controller = new AbortController()
    const visit: Visit = {
      controller,
      status: job.onUnsubscribe ?? "stream",
      key: keys.get(job),
    }
    live.set(job, visit)
    const current = () => live.get(job) === visit
    // Mail can wait behind a key change or cancellation. Only one delivery
    // consumes a task or timer, while streams and progress can send many times.
    function accept(stream?: true) {
      if (!current() || visit.status === "spent") return false
      if (!stream && visit.status !== "stream") visit.status = "spent"
      return true
    }
    try {
      job.run(state, {
        key: visit.key,
        signal: controller.signal,
        parent,
        current,
        ready: () => listeners.size > 0 && !queue.size,
        send(event, { stream, guard } = {}) {
          if (current() && (!guard || guard()))
            host.send({ event, accept: () => (!guard || guard()) && accept(stream) })
        },
      })
    } catch (cause) {
      if (current()) report(cause)
    }
  }

  return {
    start(state: Tagged, index?: number) {
      keys ??= select(state)
      if (index === undefined) for (const job of jobs) begin(job)
      else begin(jobs[index]!)
    },
    release({ kind, state: next, [trail]: chain }: Exit & Path, event?: Tagged) {
      const selected = event && select(next)
      const leaving: Runner[] = []
      const aborts: (() => void)[] = []
      for (const [job, visit] of live) {
        // An automatic path can exit and re-enter a group in one public step.
        const { keep } = job
        if (
          kind === "pause"
            ? visit.status === "stream" || visit.status === "cancel"
            : !selected?.has(job) ||
              (keep ? chain?.path.some(({ from }) => !keep(from)) : kind === "enter") ||
              (job.debounce && event && !internal.has(event._tag)) ||
              !(job.same ?? Object.is)(visit.key, selected.get(job))
        )
          leaving.push(job)
      }
      keys = selected
      // Detach every outgoing scope before firing any abort listener. A listener may resubscribe.
      for (const job of leaving) {
        const visit = live.get(job)
        live.delete(job)
        const detached = job.detach?.()
        if (detached) aborts.push(detached)
        if (visit) aborts.push(() => visit.controller.abort())
      }
      for (const job of live.keys()) {
        const reconciled = job.reconcile?.(selected?.get(job))
        if (reconciled) aborts.push(reconciled)
      }
      return () => aborts.forEach((abort) => abort())
    },
  }
}
