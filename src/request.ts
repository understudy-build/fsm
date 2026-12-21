import type { Keys as UnionKeys, Target } from "./edge.js"
import { choices, expand } from "./graph.js"
import type { Context, Outcome, Keys, Request, Failure as TaskFailure } from "./activity.js"
import { cancelled, deferred, type Tagged, type Variant, type Single } from "./model.js"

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
      const tags = options?.until
      if (!Array.isArray(tags) || !tags.length)
        throw new TypeError("Request needs valid completion states")
      const until = resolve ? tags.map(resolve) : [...tags]
      if (until.some((tag) => !states.has(tag)))
        throw new TypeError("Request needs valid completion states")
      const [branch] = choices(route as Outcome, state + "." + name)
      const { to, map } = branch!
      const { source } = context
      events.add(name)
      add(name, [
        {
          ...branch,
          ...(map && source && { map: (state: Tagged, event: unknown) => map(source(state), event) }),
          to: resolve && to !== null ? resolve(to) : to,
          until,
        },
      ])
      context.flow.workflows = workflows
      install(context)
    },
  }
}

type Row<T, C> = [Target<C>] extends [keyof T] ? T[Target<C>] : {}
type Failure = { _tag: "cancelled" } | { _tag: "stopped" } | { _tag: "stale" }
type TaskResult<R, N> = [N] extends [never]
  ? never
  : R[N & keyof R] extends Request<infer _S, infer V, infer Spec, infer _P>
    ? { _tag: "done"; value: V } | { _tag: "failed"; error: TaskFailure<Spec> }
    : never
type Skipped<J> = J extends { spec: infer Spec }
  ? "when" extends UnionKeys<Spec>
    ? { _tag: "skipped" }
    : never
  : never
type Tasks<R, Sync> = {
  readonly [N in Keys<R, "task">]:
    | TaskResult<R, N>
    | Failure
    | Extract<Sync, { _tag: "refused" }>
    | Skipped<R[N & keyof R]>
}
type Handle<Results, Value> = Promise<Value> & {
  readonly [N in keyof Results]: Promise<Results[N]>
}
type Automatic<R, Sync, Results = Tasks<R, Sync>> = [keyof Results] extends [never]
  ? Sync
  : Handle<Results, [Single<keyof Results>] extends [never] ? Results : Results[keyof Results]>
// A single mapper can target both synchronous and task-bearing rows.
type ByTarget<T, K, Sync> = [K] extends [never]
  ? Sync
  : K extends keyof T
    ? Automatic<T[K], Sync>
    : Sync
export type Dispatch<S extends Tagged, T, C, Sync> =
  C extends Start<infer B, infer P extends Options>
    ? Handle<
        Tasks<Row<T, B>, Sync>,
        Variant<S, P["until"][number]> | Failure | Extract<Sync, { _tag: "refused" }>
      >
    : ByTarget<T, Target<C>, Sync>
export type ValidStart<T, P> = P extends Options
  ? P["until"][number] extends keyof T
    ? true
    : false
  : false

type Jobs = Record<string, ReturnType<typeof deferred>>
export type Call = {
  promise: Promise<object>
  jobs: Jobs
  workflow: Workflow | undefined
  end: (reason?: Tagged) => void
}

// The compiler records task names per destination. The scheduler decides which
// activation owns each promised outcome, including work shared across leaves.
export function install({ flow, state }: Context, name?: string) {
  const tasks = (flow.tasks ??= new Map<string | null, string[]>())
  flow.open ??= (route) => open(tasks, route)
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
    close(reason: Tagged = cancelled) {
      for (const workflow of active) workflow.complete(reason)
      active.clear()
    },
    prepare({ state, kind }: import("./graph.js").Result & { _tag: "accepted" }, call?: Call) {
      const incoming = call?.workflow
      if (!active.size && !incoming) return
      const replace = call && kind === "enter"
      const finishing: Workflow[] = []
      function select(workflow: Workflow) {
        if (workflow.until.includes(state._tag)) finishing.push(workflow)
      }
      if (!replace) active.forEach(select)
      if (incoming) select(incoming)
      function finish(result: Tagged) {
        for (const workflow of finishing) {
          workflow.complete(result)
          active.delete(workflow)
        }
      }
      // A callable then would let an extra payload field settle the promise.
      if (finishing.length && "then" in state && typeof state.then === "function") {
        finish(cancelled)
        throw new TypeError("Workflow results cannot have a callable then")
      }
      // A key selector can still throw. Leave valid workflows alone until commit.
      return () => {
        if (replace) this.close()
        if (incoming) active.add(incoming)
        finish(state)
      }
    },
  }
}

function open(tasks: ReadonlyMap<string | null, string[]>, { to, until }: import("./graph.js").Target) {
  const names = tasks.get(to) ?? []
  if (!until && !names.length) return
  const jobs: Jobs = Object.create(null)
  const promises = names.map((name) => (jobs[name] = deferred()).promise)
  const workflow = until && { ...deferred(), until }
  const promise =
    workflow?.promise ??
    Promise.all(promises).then((values) =>
      values.length === 1 ? values[0]! : Object.fromEntries(names.map((name, i) => [name, values[i]])),
    )
  names.forEach((name, i) =>
    Object.defineProperty(promise, name, { value: promises[i], enumerable: true }),
  )
  return {
    promise,
    jobs,
    workflow,
    end(reason: Tagged = cancelled) {
      for (const name of names) jobs[name]!.complete(reason)
      workflow?.complete(reason)
    },
  }
}
