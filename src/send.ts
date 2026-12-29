import type { Context, Keys, Failure as TaskFailure } from "./activity.js"
import type { Destinations, Keys as UnionKeys, Target } from "./edge.js"
import type { Result } from "./graph.js"
import type { Reply } from "./lifetime.js"
import type { Matched } from "./matching.js"
import { deferred, type Event, type Path, type Snapshot, type Status } from "./model.js"

/**
 * Steps can outlive actors. Clear the messages and the reference to the actor
 * at the end of each synchronous turn, leaving each step with just its position.
 */
export type Turn = {
  waiters: Set<Waiter> | undefined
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
  readonly waiters: Set<Waiter>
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
/** Who follows the deliveries of an actor. The journal hears the rest too, in production once `record` asks. */
export interface Waiters extends Set<Waiter> {
  running?: () => boolean
  /** Whether the work of the current visit has begun. Some of it can outlive the last subscriber. */
  begun?: true | undefined
  /** Called when a subscriber arrives or a parent resumes, which can start work. */
  resumed?: () => void
  /**
   * Called with everything that was thrown outside a delivery, by each owner that hears of it. Without a
   * `thrown` it goes on to the caller.
   */
  failed?: (cause: unknown, thrown?: Throw) => void
}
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

export type Inbox = readonly [
  waiters: Waiters,
  cursor: () => Cursor,
  trace: <A extends NonNullable<Moment["step"]>>(step: A, moment?: Moment) => A,
  /** Give a step its position before `trace` tells the waits, so a stop in between comes after it. */
  place: (step: NonNullable<Moment["step"]>, moment: Moment) => void,
]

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
  jobs: Jobs
  /** Whether a state owns one of these tasks. The other branches of a choice only offer theirs. */
  owns: (state: string) => boolean
  end: (reason: Status) => void
}

// The compiler records task names per state. The scheduler decides which activation
// owns each promised outcome, including work shared across leaves.
export function install({ flow, state, name }: Context) {
  const byState = (flow.tasks ??= new Map<string, string[]>())
  const names = byState.get(state)
  if (names) names.push(name)
  else byState.set(state, [name])

  // The actor supplies the receipt builder so a task declaration alone can omit match.
  flow.open ??= (routes, { from, receipt }) => {
    const jobs: Jobs = Object.create(null)
    const tasks: Call["tasks"] = Object.create(null)
    for (const { to } of routes) {
      for (const name of byState.get(to ?? from) ?? [])
        tasks[name] = (jobs[name] ??= deferred(receipt)).promise
    }
    if (!Object.keys(jobs).length) return
    return {
      tasks: Object.freeze(tasks),
      jobs,
      owns: (state) => byState.has(state),
      end(reason) {
        for (const name in jobs) jobs[name]!.complete(reason)
      },
    }
  }
}
