import type { Destinations, Keys as UnionKeys, Target } from "./edge.js"
import type { Result } from "./graph.js"
import type { Context, Keys, Request, Failure as TaskFailure } from "./activity.js"
import { deferred, type Path, type Snapshot, type Status } from "./model.js"

/**
 * What an actor did, in order: each message it handled or dropped, and each stop or pause. While
 * the code that made a send still runs, one moment leads to the next.
 */
export interface Moment {
  /** A stop, a pause and the step limit have no event. */
  readonly event?: unknown
  readonly request?: Call | undefined
  /** Undefined while the message is queued. */
  step?: (Result & Path) | Status
  waited?: true
  /** Null once that code has run: nothing after this moment is recorded. */
  next?: Moment | null
}
export type Waiter = (step: NonNullable<Moment["step"]>, moment: Moment) => void
export interface Sending extends Moment {
  readonly waiters: Set<Waiter>
}
declare const follow: unique symbol
/** A send that `waitFor` can follow. */
export interface Followed<out S extends Snapshot> {
  readonly [follow]: S
}

// Exporting this alias would stop a module that exports a send from emitting its declarations.
type Failure = { status: "cancelled" } | { status: "stopped" } | { status: "stale" }
type Skipped = { status: "skipped" }
type Results<J> =
  J extends Request<infer _S, infer V, infer Spec, infer _P>
    ? | { status: "done"; value: V }
      | { status: "failed"; error: TaskFailure<Spec> }
      | ("when" extends UnionKeys<Spec> ? Skipped : never)
    : Skipped
type Names<T, K> = K extends keyof T ? Keys<T[K], "task"> : never
// A route can enter one of several states. The task of a state it did not enter is skipped.
type Tasks<T, K, Sync, N extends string = Names<T, K>> = {
  readonly [J in N]:
    | (K extends keyof T ? (J extends keyof T[K] ? Results<T[K][J]> : Skipped) : never)
    | Failure
    | Extract<Sync, { status: "refused" }>
}
type Pending<R> = {
  /** One promise per task that the event can start. None of them reject. */
  readonly tasks: { readonly [N in keyof R]: Promise<R[N]> }
  /** Every task outcome, keyed by task name. */
  readonly settled: Promise<R>
}
// A list declares every destination. A union typed into one route names just one of them.
type Lands<S extends Snapshot, T, K, Sync> = K extends unknown
  ? Sync & Pending<Tasks<T, K, Sync>> & Followed<S>
  : never
/** What a send returns: its step, plus the outcomes of the tasks it can start. */
export type Sent<S extends Snapshot, T, F extends string, C, Sync> = C extends readonly unknown[]
  ? Sync & Pending<Tasks<T, Destinations<C, F>, Sync>> & Followed<S>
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
  const tasks = (flow.tasks ??= new Map<string, string[]>())
  flow.open ??= (routes, from) => open(tasks, { routes, from })
  const names = tasks.get(state)
  if (names) names.push(name)
  else tasks.set(state, [name])
}

function open(
  names: ReadonlyMap<string, string[]>,
  { routes, from }: { routes: readonly import("./graph.js").Target[]; from: string },
): Call | undefined {
  const jobs: Jobs = Object.create(null)
  const tasks: Call["tasks"] = Object.create(null)
  for (const { to } of routes) {
    for (const name of names.get(to ?? from) ?? []) tasks[name] = (jobs[name] ??= deferred()).promise
  }
  if (!Object.keys(jobs).length) return
  return {
    tasks: Object.freeze(tasks),
    jobs,
    owns: (state) => names.has(state),
    end(reason) {
      for (const { complete } of Object.values(jobs)) complete(reason)
    },
  }
}
