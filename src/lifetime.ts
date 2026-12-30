import type { Plan, Services } from "./activity.js"
import type { Start } from "./edge.js"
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
import { checkNames } from "./names.js"
import { select, type Runs } from "./select.js"
import type { Throw } from "./send.js"
import { jobs, type Handles, type Node, type Working } from "./tree.js"
import type { Clock, Control, Notify } from "./work.js"

declare const process: { env: { NODE_ENV?: string } }

export type Job = Exclude<Plan, { members: unknown }>
/** One run of a job. A job that a group owns outlasts a visit to one state. */
export type Run = {
  readonly plan: Job
  readonly key: unknown
  /** Present once the service started. */
  controller?: AbortController | undefined
  outcome?: ReturnType<typeof deferred> | undefined
  /** Services see it as `runId`. A save writes it down, so the run keeps it in another process. */
  id?: string | undefined
  /** When a timer fires. Its start decides it, unless a save already did. */
  due?: number | undefined
  /** Its place among all that started. Timers that are due together fire in this order. */
  turn?: number
  /** It replied, or its moment passed, so it does not run again during this visit. */
  done?: true | undefined
  /** What the step gave to the call that it started. */
  readonly input?: unknown
  /** What it borrows while it runs. */
  held?:
    | { readonly key: unknown; readonly value: unknown; readonly publication: unknown }
    | undefined
  /** Its service has not returned yet, so a loss waits. */
  opening?: true | undefined
  /** Its failure is on the way, or the cleanup of its last loan runs. It does not start meanwhile. */
  lost?: true | undefined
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
  /** Hears the step before anyone else, or `cancelled` when a mapper or a guard threw on the event. */
  commit?: (step: { readonly status: string; readonly [fault]?: (report: Report) => void }) => void
}
export type Owner = {
  /** Whether the parent runs its work now. */
  running: () => boolean
  terminal: (state: Snapshot) => boolean
  commit: (state: Snapshot) => void
  report: Report
}
export type Report = (cause: unknown, thrown?: Throw) => void
export type Host = {
  owner: Owner | undefined
  entry: Entry<Snapshot> | undefined
  opts: Settings | undefined
  handles: Handles
  session: typeof import("./actor.js").session
  Inbox: typeof import("./inbox.js").Inbox
  cursor: (inbox: import("./inbox.js").Inbox) => import("./send.js").Cursor
  receipt: Receipt
  control: Control | undefined
  report: Report
  notify: Notify
  get: () => Snapshot
  send: (reply: Reply) => void
  internal: ReadonlySet<string>
  /** How many messages wait for their turn, which comes before any work starts. */
  waiting: () => number | undefined
  running: () => boolean
}
/** A region leaves with the state that runs it. Its own machine does not move. */
export type Change = Path &
  Snapshot & {
    readonly kind: "enter" | "stay" | "leave" | "pause" | "stop"
    readonly starts?: readonly Start[]
  }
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
  /** The run ended, maybe before the work of this visit could begin. It then waits for the next event. */
  rest?(): void
}

type Selected = Parameters<Working["adopt"]>[1]

let turns = 0

// A task, timer or watch installs the scheduler. Child-only trees need none of it.
export function manage(plans: readonly Job[], host: Host): Work {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const { opts, control, report, get, internal, running, waiting, handles } = host
  if (!production && opts?.children && Object.keys(opts.children).length)
    invalid("Unknown child binding")
  const launchers = plans.map((plan) => plan[bind](host))
  if (!production) checkNames(opts, plans)

  let runs: Runs<Job, Run> = new Map()
  // A pause or stop leaves the choice of the next work to the next subscriber.
  let selected = false
  // The next start comes from a first subscriber, not from a step that a save already followed.
  let cold = true
  // The timers of a save, in the order in which they started then.
  const resumed: Run[] = []
  const ready = () => running() && !waiting() && !control?.idle
  const pending = (run: Run) => !run.controller && !run.done && !run.over && !run.lost && ready()
  function each(visit: (run: Run) => void) {
    runs.forEach((family) => family.forEach(visit))
  }

  // The declaration of work that borrows, or of a call, brings the code for it.
  const scheduler = { host, each, pending, launch, deliver }
  const lending = plans.find(({ needs }) => needs)?.needs?.lend(plans, scheduler)
  const calls = plans.find(({ asked }) => asked)?.asked

  function begin(run: Run) {
    if (!pending(run)) return
    if (run.plan.needs) lending!.begin(run)
    else launch(run)
  }

  // Mail can wait behind a key change or cancellation. Only one delivery
  // consumes a task or timer, while streams and progress can send many times.
  function deliver(run: Run, event: Event, stream?: true) {
    const { plan, controller } = run
    if (run.over) {
      if (!production && !stream) late(handles, event)
      return
    }
    // A supply replaces a loan at once and tells each borrower in turn. No old loan speaks in between.
    const gone = () => run.held && lending!.gone(run, stream)
    if (gone()) return
    try {
      host.send({
        event,
        outcome: stream ? undefined : run.outcome,
        commit(step) {
          step[fault]?.(report)
        },
        accept() {
          if (run.over || run.done || run.controller !== controller || gone()) return false
          if (!stream) {
            if (plan.onUnsubscribe) run.done = true
            if (!production) settled(handles, run)
            // Completing the service and accepting its transition are independent.
            run.outcome?.complete(
              event.type === plan.name + ".done"
                ? { status: "done", value: event.data }
                : { status: "failed", error: event.data },
            )
          }
          // Every failure ends in the private reply that its declaration reserves.
          if (event.type.endsWith(".fail")) report(event.data, { routed: true })
          return true
        },
      })
    } catch (cause) {
      // A timer or a source has no caller that could catch the step limit.
      report(cause)
    }
  }

  function launch(run: Run) {
    const { plan } = run
    run.turn = ++turns
    const controller = (run.controller = new AbortController())
    const { signal } = controller
    if (plan.kind === "task") run.outcome ??= deferred(host.receipt)
    control?.began(run)
    if (!production) began(handles, run)
    try {
      launchers[plans.indexOf(plan)]!(get().data, {
        run,
        signal,
        send(event, stream) {
          // What a service returns at once has happened, whatever it did to its loan.
          if (run.opening && !stream) run.held = undefined
          if (run.over || run.controller === controller) deliver(run, event, stream)
        },
        end() {
          if (run.controller !== controller) return
          run.done = true
          if (plan.needs) lending!.release()
          if (!production) settled(handles, run)
        },
      })
    } catch (cause) {
      if (!run.over) report(cause)
    }
  }

  function prepare(...[change, mail = {}]: Parameters<Work["prepare"]>): Commit {
    const { kind, state } = change
    const { event, request, idle, fresh } = mail
    const live = kind === "enter" || kind === "stay"
    const closing = !!host.owner?.terminal(change)
    const next =
      live && !idle
        ? select<Job, Run>(plans, {
            step: change,
            previous: fresh ? undefined : runs,
            input: event && !internal.has(event.type),
            closing,
            open: ({ plan, key }) => ({ plan, key }),
          })
        : new Map()
    // A pause keeps the calls that started, since no subscriber could start them again.
    const expire =
      (live || kind === "pause") && !idle && !closing
        ? calls?.(next, { plans, change, runs: fresh ? undefined : runs, scheduler })
        : undefined

    return (after) => {
      // Revoke every run before firing any abort listener. Listeners can resubscribe.
      runs.forEach((family, plan) => {
        const kept = next.get(plan)
        if (kept !== family)
          family.forEach((run, key) => {
            if (
              kind === "pause" &&
              !plan.asked &&
              (run.done || run.lost || (run.controller && plan.onUnsubscribe === "finish"))
            )
              next.set(plan, new Map([[key, run]]))
            else if (kept?.get(key) !== run) {
              run.over = true
              if (!production) ended(handles, run, kind)
              after.push(() => {
                run.outcome?.complete(kind === "stop" ? stopped : cancelled)
                run.controller?.abort()
              })
            }
          })
      })
      runs = next
      lending?.release(after)
      expire?.(after)
      selected = live
      cold ||= !live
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
        else if (run.done) task.complete(cancelled)
        else run.outcome = task
      }
    }
  }

  function prime(state: Snapshot) {
    if (!selected) prepare({ kind: "stay", ...state })([])
  }

  const working: Working = {
    clock: opts?.clock,
    active: running,
    each,
    adopt({ work = [], ...at }, step) {
      const pick = (step: Selected, previous?: typeof runs) =>
        select<Job, Run>(plans, {
          step,
          previous,
          closing: !!host.owner?.terminal(step),
          open({ plan, key }) {
            const saved = previous ? undefined : work.find(({ name }) => name === plan.name)
            return { ...saved, plan, key }
          },
        })
      // The rules take an ordinary step from the saved position, which decides what goes on.
      runs = pick(at)
      if (step[trail]) runs = pick(step, runs)
      each((run) => {
        if (run.due !== undefined)
          resumed[work.findIndex(({ name }) => name === run.plan.name)] = run
        if (!production && run.done) spent(handles, run)
      })
      resumed.forEach((run) => (run.turn = ++turns))
      selected = true
    },
  }
  // Regions save their work with that of the state that runs them, so they replace this.
  Object.defineProperty(handles, jobs, { value: working, configurable: true })
  if (host.entry && opts?.restore?.work) working.adopt(opts.restore, host.entry)

  return {
    prepare,
    prime,
    start(state, index) {
      prime(state)
      if (ready()) resumed.splice(0).forEach(begin)
      if (index == null) each(begin)
      else runs.get(plans[index]!)?.forEach(begin)
      if (cold) working.hooks?.forEach((tell) => tell())
      cold = false
    },
    interrupt() {
      each((run) => {
        if (run.controller) return
        if (run.plan.asked) run.done = true
        run.outcome?.complete(cancelled)
        run.outcome = undefined
      })
    },
  }
}
