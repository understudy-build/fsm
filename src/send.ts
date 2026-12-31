import type { Context, Keys, Failure as TaskFailure } from "./activity.js"
import type { Destinations, Keys as UnionKeys, Target } from "./edge.js"
import type { Result } from "./graph.js"
import type { Inbox } from "./inbox.js"
import type { Reply, Change, Job, Run } from "./lifetime.js"
import type { Matched } from "./matching.js"
import {
  cancelled,
  trail,
  deferred,
  type Event,
  type Path,
  type Snapshot,
  type Status,
} from "./model.js"
import type { Runs } from "./schedule.js"

/**
 * Steps can outlive actors. Clear the messages and the reference to the actor
 * at the end of each synchronous turn, leaving each step with just its position.
 */
export type Turn = {
  inbox: Inbox | undefined
  deliveries: Moment[]
}
export interface Cursor {
  readonly turn: Turn
  /** A queued send receives its position only when it runs. */
  index?: number
  waited?: true
  /** Every outcome of the send, once someone asked for it. */
  settled?: Promise<Record<string, unknown>>
}
export interface Moment {
  /** A stop, a pause and the step limit have no event. */
  readonly event?: unknown
  readonly request?: Call | undefined
  readonly cursor?: Cursor
  /** Present on the reply of a task or timer, which spends it even when the machine refuses. */
  readonly accept?: unknown
  readonly origin?: Origin
  step?: (Result & Path) | Status
  /** What cancelled the event. */
  thrown?: Throw
}
/** The region whose view sent an event. The whole machine takes it, and that region answers. */
type Origin = {
  readonly inbox: Inbox
  readonly moment: Moment
  /** The machine dropped or refused the event before any region moved. */
  readonly end: (reason: Status) => void
  /** Answer a region that ignored its own send while another one took it. */
  readonly settle: () => void
}
export interface Mail<E = Event> extends Moment {
  readonly event: E
  readonly accept?: () => boolean
  readonly outcome?: Reply["outcome"]
  /** The methods that sent it, which only the visit they belong to can use. */
  readonly actions?: object
  readonly commit?: Reply["commit"]
}
export type Waiter = (step: NonNullable<Moment["step"]>, moment: Moment) => void
/** One throw, on its way through the owners of an actor. */
export type Throw = {
  readonly cause?: unknown
  /** The machine handled it, even if it refused the reply. A missing listener is safe. */
  readonly routed?: true
  /** It goes on to the caller, who can report it in turn. */
  readonly escapes?: boolean
  /** The journals that keep it already. */
  logs?: Set<object>
}

type Denied =
  | { readonly status: "refused"; readonly reason: unknown }
  | { readonly status: "ignored" }
declare const follow: unique symbol
/** A queued send can still be refused or ignored when its turn comes. */
export interface Followed<
  out S extends Snapshot,
  out Later extends Denied = Denied,
> extends Matched {
  readonly [follow]: readonly [S, Later]
}

// Exporting this alias would stop a module that exports a send from emitting its declarations.
type Interrupted = { status: "cancelled" } | { status: "stopped" }
type Skipped = { status: "skipped" }
type Results<C> = C extends { kind: "task"; result?: (source: never) => infer V; spec: infer J }
  ? | { status: "done"; value: V }
    | { status: "failed"; error: TaskFailure<J> }
    | ("when" extends UnionKeys<J> ? Skipped : never)
  : Skipped
// Distribute over the selected rows, so a job missing in a possible state can be skipped.
type Outcome<Row, J> = Row extends unknown
  ? J extends keyof Row
    ? Results<Row[J]>
    : Skipped
  : never
type Names<Row> = Row extends unknown ? Keys<Row, "task"> : never
type Tasks<Row, Other> = [Names<Row>] extends [never]
  ? {}
  : {
      readonly [J in Names<Row>]: Matched & (Outcome<Row, J> | Other)
    }
type Pending<R> = {
  /** One promise per task that the event can start. None of them reject. */
  readonly tasks: { readonly [N in keyof R]: Promise<R[N]> }
  /** Every task outcome, keyed by task name. */
  readonly settled: Promise<R>
}
// Split on the immediate status, retaining all possible replies for queued sends.
// Anything but an accepted or queued send reserved nothing, so its tasks report its own status.
type WithTasks<Row, Step, Later = Extract<Step, Denied>> = Step extends { status: "accepted" }
  ? Step & Pending<Tasks<Row, Interrupted>>
  : Step extends Denied | { status: "stale" }
    ? Step & Pending<{ readonly [J in Names<Row>]: Matched & Step }>
    : Step & Pending<Tasks<Row, Interrupted | { status: "stale" } | Later>>
// A list declares every destination. A union typed into one route names just one of them.
type Lands<S extends Snapshot, T, K, Sync> = K extends unknown
  ? WithTasks<T[K & keyof T], Sync> & Followed<S, Extract<Sync, Denied>>
  : never
/** What a send returns: its step, plus the outcomes of the tasks it can start. */
export type Sent<S extends Snapshot, T, F extends string, C, Sync> = C extends readonly unknown[]
  ? WithTasks<T[Destinations<C, F> & keyof T], Sync> & Followed<S, Extract<Sync, Denied>>
  : Lands<S, T, Target<C, F>, Sync>

type Jobs = Record<string, ReturnType<typeof deferred>>
export type Call = {
  tasks: Record<string, Promise<Status>>
  commit: (
    plans: readonly Job[],
    at: { step: Change; runs: Runs<Job, Run>; closing: boolean },
  ) => void
  /** Whether a state owns one of these tasks. The other branches of a choice only offer theirs. */
  owns: (state: string) => boolean
  end: (reason: Status) => void
}

// Only task declarations install this hook. A send reserves promises for its possible
// destinations, then binds them to the runs the scheduler selected at commit.
export function install({ flow, state, name }: Context) {
  const byState = (flow.tasks ??= new Map<string, string[]>())
  const names = byState.get(state)
  if (names) names.push(name)
  else byState.set(state, [name])

  // The actor supplies the receipt builder so a task declaration alone can omit match.
  flow.open ??= (routes, { from, receipt }) => {
    const jobs: Jobs = Object.create(null)
    let tasks: Call["tasks"] | undefined
    for (const { to } of routes) {
      for (const name of byState.get(to ?? from) ?? [])
        (tasks ??= Object.create(null))[name] = (jobs[name] ??= deferred(receipt)).promise
    }
    if (!tasks) return
    return {
      tasks: Object.freeze(tasks),
      commit(plans, { step, runs, closing }) {
        const { state } = step
        const landed = step[trail]?.path[0]?.from ?? state
        for (const plan of plans) {
          const task = plan.kind === "task" && jobs[plan.name]
          if (!task) continue
          const [run] = runs.get(plan)?.values() ?? []
          // An automatic rule can leave the owner of a task before the task starts.
          const left = (closing || !plan.from.has(state)) && plan.from.has(landed)
          if (!run) task.complete(left ? cancelled : { status: "skipped" })
          else if (run.outcome) task.complete(run.outcome.promise)
          // It replied before the save, which does not hold the result.
          else if (run.done) task.complete(cancelled)
          else run.outcome = task
        }
      },
      owns: (state) => byState.has(state),
      end(reason) {
        for (const name in jobs) jobs[name]!.complete(reason)
      },
    }
  }
}
