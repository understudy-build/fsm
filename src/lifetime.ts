import type { Bindings, Plan, Services } from "./activity.js"
import type { Clock, Control, Keyed, Notify, Store, Runner, Setup } from "./work.js"
import { invalid, trail, type Path, type Tagged } from "./model.js"
import type { Handles, Node } from "./tree.js"

type Visit = {
  key: unknown
  controller: AbortController
  status: NonNullable<Runner["onUnsubscribe"]> | "spent" | "stream"
}
type Settings = Services & {
  clock?: Clock
  work?: Setup<unknown>
  watch?: Setup<unknown, "across">
  each?: Keyed<unknown>
  restore?: Node
}
export type Reply = {
  event: Tagged
  accept: () => boolean
  commit: (() => void) | undefined
}
type Host = {
  opts: Settings | undefined
  handles: Handles
  store: Store | undefined
  control: Control | undefined
  report: (cause: unknown) => void
  notify: Notify
  get: () => Tagged
  send: (reply: Reply) => void
  internal: ReadonlySet<string>
  queue: ReadonlySet<unknown>
  listeners: ReadonlySet<unknown>
}
type Exit = { kind: "pause" | "stop" | "enter" | "stay"; state: Tagged }

// Every declaration and worker setup supplies this same scheduler. Pure actors
// without work need only the mailbox and the visit's action table.
export function manage(
  model: { states: readonly string[]; plans: readonly Plan[]; internal: readonly string[] },
  host: Host,
) {
  const { opts, handles, store, control, report, notify, get, internal, listeners, queue } = host
  const services = new Map<string, unknown>(Object.entries(opts?.tasks ?? {}))
  const children = opts?.children && new Map(Object.entries(opts.children))
  const live = new Map<Runner, Visit>()
  const watches = opts?.watch?.install(model) ?? []
  const reconcile = opts?.each?.install()
  const parent = {
    get,
    clock: opts?.clock,
    report,
    notify,
    store,
    plans: model.plans,
    restore: opts?.restore?.children,
  }
  const bindings: Bindings = { parent, services, control, handles, children }
  const jobs = model.plans.map((plan) => plan.bind(bindings))
  if (children?.size) invalid("Unknown child binding")
  if (services.size) invalid("Unknown task binding")
  const work = opts?.work
  if (work) jobs.push(...work.install(model))

  const keyed = [...watches, ...jobs].filter((job) => job.key)
  let keys: Map<Runner, unknown> | undefined
  const owns = (job: Runner, state: Tagged) =>
    job.keep ? job.keep(state._tag) : job.state === state._tag
  // Check all entering and retained keys together, before cancelling the old
  // visit or publishing the new one. Startup reuses that selection.
  function select(state: Tagged) {
    if (!keyed.length) return
    const next = new Map<Runner, unknown>()
    for (const job of keyed) if (owns(job, state)) next.set(job, job.key!(state))
    return next
  }

  function begin(job: Runner) {
    if (live.has(job) || !listeners.size || queue.size) return
    const state = get()
    if (!owns(job, state)) return
    const controller = new AbortController()
    const visit: Visit = {
      controller,
      status: job.onUnsubscribe ?? "stream",
      key: keys?.get(job),
    }
    live.set(job, visit)
    const current = () => live.get(job) === visit
    // Mail can wait behind a key change or cancellation. Only one delivery
    // consumes a task or timer, while streams can send many times.
    function accept() {
      if (!current() || visit.status === "spent") return false
      if (visit.status !== "stream") visit.status = "spent"
      return true
    }
    try {
      job.run(state, {
        key: visit.key,
        signal: controller.signal,
        parent,
        current,
        send(event, commit) {
          if (current()) host.send({ event, accept, commit })
        },
      })
    } catch (cause) {
      if (current()) report(cause)
    }
  }

  return {
    start(state: Tagged) {
      keys ??= select(state)
      const members = reconcile?.(state) ?? []
      for (const job of watches) begin(job)
      for (const job of members) begin(job)
      for (const job of jobs) begin(job)
    },
    release(
      { kind, state: next, [trail]: chain }: Exit & Path,
      mail?: { event: Tagged; commit?: (() => void) | undefined },
    ) {
      // An automatic path can exit and re-enter a group in one public step.
      const stays = (keep: (tag: string) => boolean) =>
        keep(next._tag) && !chain?.path.some(({ from }) => !keep(from))
      const selected = mail && select(next)
      const leaving: Runner[] = []
      for (const [job, visit] of live) {
        if (
          kind === "pause"
            ? visit.status === "stream" || visit.status === "cancel"
            : kind === "stop" ||
              (job.keep ? !stays(job.keep) : kind === "enter") ||
              (job.debounce && mail && !internal.has(mail.event._tag)) ||
              !(job.same ?? Object.is)(visit.key, selected?.get(job))
        )
          leaving.push(job)
      }
      reconcile?.(listeners.size ? next : undefined, leaving)
      keys = selected
      mail?.commit?.()
      if (kind !== "stay") bindings.release?.(kind, stays)
      // Detach every outgoing scope before firing any abort listener. A listener may resubscribe.
      const controllers = leaving.map((job) => {
        const visit = live.get(job)
        live.delete(job)
        return visit?.controller
      })
      return () => controllers.forEach((controller) => controller?.abort())
    },
  }
}
