import type { Destinations, Keys as UnionKeys, Target } from "./edge.js"
import { choices, expand } from "./graph.js"
import type { Context, Outcome, Keys, Request, Failure as TaskFailure } from "./activity.js"
import {
  cancelled,
  deferred,
  snapshot,
  trail,
  type Path,
  type Snapshot,
  type Status,
  type Variant,
} from "./model.js"

declare const asking: unique symbol
type Options = { readonly until: readonly [string, ...string[]] }

export interface Start<C = unknown, P = Options> {
  readonly [asking]: [C, P]
  readonly until: P extends Options ? P["until"] : never
  readonly to: Target<C> | null
  readonly [expand]: (context: Context) => void
}

type Transition = string | { readonly to: string | null }
export function request<const C extends Transition, const P extends Options>(
  route: C,
  options: P,
): Start<C, P>
export function request(route: Transition, options: Options): unknown {
  return {
    to: typeof route === "string" ? route : route.to,
    until: options?.until,
    [expand](context: Context) {
      const { state, name, add, events, states, resolve } = context
      const names = options?.until
      if (!Array.isArray(names) || !names.length)
        throw new TypeError("Request needs valid completion states")
      const until = resolve ? names.map(resolve) : [...names]
      if (until.some((state) => !states.has(state)))
        throw new TypeError("Request needs valid completion states")
      const [branch] = choices(route as Outcome, state + "." + name)
      const { to } = branch!
      events.add(name)
      add(name, [{ ...branch, to: resolve && to !== null ? resolve(to) : to, until }])
      context.flow.workflows = workflows
      install(context)
    },
  }
}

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
type Lands<T, K, Sync> = K extends unknown ? Sync & Pending<Tasks<T, K, Sync>> : never
/** What a send returns: its step, plus the outcomes of the tasks it can start. */
export type Sent<S extends Snapshot, T, F extends string, C, Sync> =
  C extends Start<infer B, infer P extends Options>
    ? Lands<T, Target<B, F>, Sync> & {
        /** Resolves when the actor reaches one of the `until` states. */
        readonly finished: Promise<
          | ({ status: "done" } & Variant<S, P["until"][number]>)
          | Failure
          | Extract<Sync, { status: "refused" }>
        >
      }
    : C extends readonly unknown[]
      ? Sync & Pending<Tasks<T, Destinations<C, F>, Sync>>
      : Lands<T, Target<C, F>, Sync>
export type ValidStart<T, P> = P extends Options
  ? P["until"][number] extends keyof T
    ? true
    : false
  : false

type Jobs = Record<string, ReturnType<typeof deferred>>
export type Call = {
  tasks: Record<string, Promise<Status>>
  jobs: Jobs
  workflow: Workflow | undefined
  /** Whether a state owns one of these tasks. The other branches of a choice only offer theirs. */
  owns: (state: string) => boolean
  end: (reason?: Status) => void
}

// The compiler records task names per state. The scheduler decides which activation
// owns each promised outcome, including work shared across leaves.
export function install({ flow, state }: Context, name?: string) {
  const tasks = (flow.tasks ??= new Map<string, string[]>())
  flow.open ??= (routes, from) => open(tasks, { routes, from })
  if (name != null) {
    const names = tasks.get(state)
    if (names) names.push(name)
    else tasks.set(state, [name])
  }
}

type Workflow = ReturnType<typeof deferred> & { until: readonly string[] }

// Workflow completion follows committed states, independently of task replies.
export function workflows() {
  const active = new Set<Workflow>()
  return {
    close(reason: Status = cancelled) {
      for (const workflow of active) workflow.complete(reason)
      active.clear()
    },
    commit(step: import("./graph.js").Result & { status: "accepted" } & Path, call?: Call) {
      const incoming = call?.workflow
      const landed = step[trail]?.path[0]?.from ?? step.state
      const replaced = step.kind === "enter" && (incoming || call?.owns(landed))
      if (incoming) active.add(incoming)
      // Reaching a declared state finishes a request, even when the same send replaces its work.
      for (const workflow of active) {
        if (workflow.until.includes(step.state))
          workflow.complete({ status: "done", ...snapshot<Snapshot>(step) })
        else if (replaced && workflow !== incoming) workflow.complete(cancelled)
        else continue
        active.delete(workflow)
      }
    },
  }
}

function open(
  names: ReadonlyMap<string, string[]>,
  { routes, from }: { routes: readonly import("./graph.js").Target[]; from: string },
): Call | undefined {
  const jobs: Jobs = Object.create(null)
  const tasks: Call["tasks"] = Object.create(null)
  let workflow: Workflow | undefined
  for (const { to, until } of routes) {
    if (until) workflow = { ...deferred(), until }
    for (const name of names.get(to ?? from) ?? []) tasks[name] = (jobs[name] ??= deferred()).promise
  }
  if (!workflow && !Object.keys(jobs).length) return
  return {
    tasks: Object.freeze(tasks),
    jobs,
    workflow,
    owns: (state) => names.has(state),
    end(reason: Status = cancelled) {
      for (const { complete } of Object.values(jobs)) complete(reason)
      workflow?.complete(reason)
    },
  }
}
