import type { Bindings, Plan, Services, TimerPlan } from "./activity.js"
import { began, ended, late, settled, spent } from "./journal.js"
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
import { select, type Runs } from "./select.js"
import type { Handles, Jobs, Node, Saved } from "./tree.js"
import type { Clock, Control, Notify } from "./work.js"

declare const process: { env: { NODE_ENV?: string } }

export type Job = Exclude<Plan, { members: unknown }>
/** One run of a job. A job that a group owns outlasts a visit to one state. */
export type Run = {
  readonly plan: Job
  readonly key: unknown
  /** Present once the service started. */
  controller?: AbortController
  outcome?: ReturnType<typeof deferred> | undefined
  /** Services see it as `runId`. A save writes it down, so the run keeps it in another process. */
  id?: string | undefined
  /** When a timer fires. */
  due?: number | undefined
  /** What the last subscriber does to it. A task or timer that replied is spent. */
  status?: "finish" | "cancel" | "spent" | undefined
  /** A later commit dropped it, so its replies count for nothing. */
  over?: true
}
type Settings = Services & {
  clock?: Clock | undefined
  restore?: Node | undefined
}
export type Reply = {
  outcome?: Run["outcome"]
  event: Event
  accept: () => boolean
  commit?: (step: { readonly status: string; readonly [fault]?: (report: Report) => void }) => void
}
export type Owner = {
  terminal: (state: Snapshot) => boolean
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
/** A region leaves with the state that runs it. Its own machine does not move. */
export type Change = Path &
  Snapshot & { readonly kind: "enter" | "stay" | "leave" | "pause" | "stop" }
/** Stop and reserve work now. Whatever calls anyone outside goes on the list, to run once all of it is done. */
export type Commit = (after: (() => void)[]) => void
export type Work = {
  /** Evaluate every guard and key. Nothing changes until the result is called. */
  prepare(
    change: Change,
    mail?: {
      readonly event?: Event | undefined
      readonly request?: import("./send.js").Call | undefined
      /** The visit ends within this same commit, so nothing starts. */
      readonly idle?: boolean | undefined
      /** The visit is new, even when its state looks like the last one. */
      readonly fresh?: boolean | undefined
    },
  ): Commit
  /** Select the first work without starting it. */
  prime?(state: Snapshot): void
  start(state: Snapshot, index?: number): void
  interrupt(): void
  /** What the running work needs to carry on after a restart. */
  jobs(): Jobs
  /** Carry on from a save, before anything starts. */
  adopt(entry: Path & Snapshot, saved: Jobs): void
}

// A task, timer or watch installs the scheduler. Child-only trees need none of it.
export function manage(plans: readonly Job[], host: Host): Work {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const { opts, control, report, notify, get, internal, listeners, queue } = host
  const services = new Map<string, unknown>(Object.entries(opts?.tasks ?? {}))
  const watches = new Map<string, unknown>(Object.entries(opts?.watch ?? {}))
  if (!production && opts?.children && Object.keys(opts.children).length)
    invalid("Unknown child binding")
  const parent = {
    get,
    clock: opts?.clock,
    report,
    notify,
  }
  const bindings: Bindings = { parent, services, watches, control }
  const launchers = new Map(plans.map((plan) => [plan, plan[bind](bindings)]))
  if (!production && services.size) invalid("Unknown task binding")
  if (!production && watches.size) invalid("Unknown watch binding")

  let runs: Runs<Job, Run> = new Map()
  // A pause or stop leaves the choice of the next work to the next subscriber.
  let selected = false
  let order = plans
  const ready = () => listeners.size > 0 && !queue.size
  const now = () => opts?.clock?.now ?? Date.now()
  const idOf = (run: Run) =>
    (run.id ??= Date.now().toString(36) + Math.random().toString(36).slice(2))
  function wait(run: Run) {
    const { ms } = run.plan as TimerPlan
    if (ms === undefined) return 0
    if (run.due !== undefined) return Math.min(ms, Math.max(0, run.due - now()))
    run.due = now() + ms
    return ms
  }

  function begin(run: Run) {
    if (run.controller || run.status || !ready()) return
    const { plan, key } = run
    const { signal } = (run.controller = new AbortController())
    run.status = plan.onUnsubscribe
    if (plan.kind === "task") run.outcome ??= deferred(host.receipt)
    const delay = wait(run)
    control?.began(run)
    if (!production) began(host.handles, plan, run)
    const current = () => !run.over
    // Mail can wait behind a key change or cancellation. Only one delivery
    // consumes a task or timer, while streams and progress can send many times.
    try {
      launchers.get(plan)!(get().data, {
        key,
        signal,
        delay,
        get runId() {
          return idOf(run)
        },
        parent,
        current,
        send(event, stream) {
          if (current())
            host.send({
              event,
              outcome: stream ? undefined : run.outcome,
              commit(step) {
                step[fault]?.(report)
              },
              accept() {
                if (!current() || run.status === "spent") return false
                if (!stream) {
                  if (run.status) run.status = "spent"
                  if (!production) settled(host.handles, run)
                  // Completing the service and accepting its transition are independent.
                  run.outcome?.complete(
                    event.type === plan.name + ".done"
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

  function prepare(...[change, mail = {}]: Parameters<Work["prepare"]>): Commit {
    const { kind, state } = change
    const { event, request, idle, fresh } = mail
    const live = kind === "enter" || kind === "stay"
    const closing = !!host.owner?.terminal(change)
    const next =
      live && !idle
        ? select<Job, Run>(
            plans,
            {
              step: change,
              previous: fresh ? undefined : runs,
              input: event && !internal.has(event.type),
              closing,
            },
            (plan, key) => ({ plan, key }),
          )
        : undefined

    return (after) => {
      const before = runs
      runs = next ?? new Map()
      order = plans
      selected = live
      // Revoke every run before firing any abort listener. Listeners can resubscribe.
      for (const [plan, family] of before)
        for (const run of family.values()) {
          const { status, outcome, controller } = run
          if (kind === "pause" && status && status !== "cancel") {
            runs.set(plan, (runs.get(plan) ?? new Map()).set(run.key, run))
          } else if (runs.get(plan)?.get(run.key) !== run) {
            run.over = true
            if (!production) ended(host.handles, run, kind)
            after.push(() => {
              outcome?.complete(kind === "stop" ? stopped : cancelled)
              controller?.abort()
            })
          }
        }
      // Reserve the selected run before a subscriber can enqueue another edit. Without a
      // subscriber the promise waits here for one, since the work will start then.
      if (!request) return
      const landed = change[trail]?.path[0]?.from ?? state
      for (const plan of plans) {
        const task = plan.kind === "task" && request.jobs[plan.name]
        if (!task) continue
        const [run] = runs.get(plan)?.values() ?? []
        // An automatic rule can leave the owner of a task before the task starts.
        const left = (idle || closing || !plan.from.has(state)) && plan.from.has(landed)
        if (!run) task.complete(left ? cancelled : { status: "skipped" })
        else if (run.outcome) task.complete(run.outcome.promise)
        // It replied before the save, which does not hold the result.
        else if (run.status) task.complete(cancelled)
        else run.outcome = task
      }
    }
  }

  function prime(state: Snapshot) {
    if (!selected) prepare({ kind: "stay", ...state })([])
  }
  return {
    prepare,
    prime,
    start(state, index) {
      prime(state)
      for (const plan of index == null ? order : [order[index]!])
        for (const run of runs.get(plan)?.values() ?? []) begin(run)
    },
    interrupt() {
      for (const family of runs.values())
        for (const run of family.values()) {
          if (run.controller) continue
          run.outcome?.complete(cancelled)
          run.outcome = undefined
        }
    },
    jobs() {
      const saved: Record<string, Saved> = Object.create(null)
      for (const [plan, family] of runs)
        for (const run of family.values()) {
          if (run.status === "spent") saved[plan.name] = { done: true }
          // A receipt or connection belongs to this process.
          else if (plan.kind === "task" && !plan.release) saved[plan.name] = { id: idOf(run) }
          else if (plan.kind === "timer" && plan.ms !== undefined) {
            wait(run)
            saved[plan.name] = { due: run.due! }
          }
        }
      return saved
    },
    adopt(entry, saved) {
      runs = select<Job, Run>(plans, { step: entry, restored: true }, (plan, key, kept) => {
        const { id, due, done } = (kept && saved[plan.name]) || {}
        const run: Run = { plan, key, id, due, status: done && "spent" }
        if (!production && done) spent(host.handles, plan, run)
        return run
      })
      selected = true
      // Several timers can be overdue. The one that was due first must fire first.
      const due = (plan: Job) => {
        const [run] = (plan.kind === "timer" && runs.get(plan)?.values()) || []
        return Number(run?.due ?? run?.key) || 0
      }
      order = [...plans].sort((a, b) => due(a) - due(b))
    },
  }
}
