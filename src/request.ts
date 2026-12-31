import {
  type Label,
  type Choice,
  type Lifetime,
  type Matched,
  type OperationKeys,
  type TaskPlan,
  type Outcome,
  type SuccessCases,
  type Context,
  select,
  reply,
  home,
} from "./activity.js"
import type { Capture } from "./direct.js"
import type { Keys as UnionKeys } from "./edge.js"
import { expand } from "./graph.js"
import { idOf } from "./id.js"
import { manage, type Run } from "./lifetime.js"
import {
  type Discriminant,
  type Problem,
  type Fits,
  bind,
  invalid,
  runtime,
  message,
} from "./model.js"
import { install } from "./send.js"
import { takeTask, type implementation, invoke } from "./service.js"
import type { Host, Launcher, Task } from "./work.js"

// V is unknown until TypeScript has read an inline service. The table checks the arms once it knows V.
type RequiredArms<V, B> = unknown extends V
  ? { readonly by?: unknown; readonly match: object }
  : [V] extends [string]
    ? string extends V
      ? never
      : { readonly by?: never; readonly match: Record<V, unknown> }
    : { readonly by: B & Discriminant<V>; readonly match: Record<Label<V, B>, unknown> }
// Keep both forms available for contextual typing. Once we know the spec,
// a missing success route should ask for done, even for a tagged result.
type Finish<V, B, R> = [R] extends [{ done: {}; match: {} }]
  ? Problem<"Choose 'done' for one destination or 'match' to route by result">
  : | { readonly done: unknown; readonly by?: never; readonly match?: never }
    | ("match" extends (unknown extends R ? string : UnionKeys<R>)
        ? { readonly done?: never } & RequiredArms<V, B>
        : never)
export type Options<S> = {
  readonly when?: (data: S) => boolean
  readonly key?: (data: S) => unknown
  readonly fail: Choice<S, unknown>
  readonly onUnsubscribe?: Lifetime
}
export type MissingProgress =
  "For 'each', use f.task({ result: f.data<Result>, progress: f.data<Progress> }, { ... })"
type NoProgress<R> = [R] extends [{ each: {} }]
  ? Problem<MissingProgress>
  : { readonly each?: never }
export type Operation<S, V, R, M = never, B = never, Progress = NoProgress<R>> = Options<S> & {
  readonly input?: keyof S & string
  readonly done?: Choice<S, V>
  readonly by?: B & NoInfer<unknown extends V ? unknown : Discriminant<V>>
  readonly match?: {
    readonly [K in keyof M]: Choice<
      S,
      NoInfer<Matched<V, K, [B] extends [never] ? Discriminant<V> : B>>
    >
  }
} & Progress &
  // Capture the caller's whole spec before checking the two ways to finish.
  // Distributing over them first can erase a guard present in just one member.
  Capture<NoInfer<Finish<V, B, R>>, R>

// Keep literals on valid specs. An invalid input or key must not intersect
// its expected type to never and make every valid sibling fail with it.
export type Settings<S, R> = Capture<
  [Exclude<keyof R, OperationKeys<R>>] extends [never]
    ? Fits<
        R,
        R,
        { fail: unknown; input?: keyof S & string; key?: (data: S) => unknown }
      > extends true
      ? R
      : unknown
    : unknown,
  R
>

export function request(
  spec: unknown,
  options: {
    bind: TaskPlan[typeof bind]
    release?: true
    service?: Pick<TaskPlan, typeof implementation | "needs">
    unbound?: boolean
  },
) {
  const job = (spec ?? {}) as {
    when?: (data: unknown) => boolean
    key?: (data: unknown) => unknown
    input?: string
    each?: Outcome
    fail: Outcome
    onUnsubscribe?: Lifetime
  } & SuccessCases
  if (job.fail === undefined || (job.done === undefined) === (job.match === undefined))
    invalid("Task needs fail and exactly one of done or match")
  return {
    kind: "task",
    spec,
    [expand](context: Context) {
      const { name, jobs, state, scope } = context
      install(context)
      // A direct event can supply the input even when nothing else produces state data.
      if (options.service) context.flow.inferred.add(state)
      const {
        input,
        when,
        key = input === undefined ? undefined : (data: unknown) => select(data, input),
      } = job
      const done = name + ".done",
        fail = name + ".fail",
        each = job.each !== undefined ? name + ".each" : undefined
      reply(context, {
        event: done,
        carries: options.unbound ? undefined : true,
        ...(job.match ? { by: job.by, match: job.match } : { choice: job.done }),
      })
      reply(context, { event: fail, carries: false, choice: job.fail })
      if (each) reply(context, { event: each, carries: true, choice: job.each! })
      if (scope?.size) return
      jobs.push(
        Object.freeze({
          ...home(context),
          name,
          kind: "task",
          [runtime]: manage,
          [bind]: options.bind,
          ...options.service,
          ...(options.release && { release: name + ".release" }),
          input,
          when,
          key,
          done,
          fail,
          each,
          // A resource stays held after its reply, and a pause releases it.
          onUnsubscribe: options.release ? undefined : (job.onUnsubscribe ?? "cancel"),
        }),
      )
    },
  }
}

const activation = Symbol()
const define = Object.defineProperty
// Every scope shares one getter, which keeps the object small.
const runId = {
  configurable: true,
  enumerable: true,
  get(this: { readonly [activation]: Run }) {
    return idOf(this[activation])
  },
}
export const bindTask = function (this: TaskPlan, host: Host): Launcher {
  const { control, report } = host
  const { name, input, done, fail, each } = this
  const service = control ? undefined : takeTask(host, this)
  return (data, { signal, send, run }) => {
    const read = () => (input === undefined ? data : select(data, input))
    const resolve = (value: unknown) => send(message(done, value))
    const reject = (error: unknown) => send(message(fail, error))
    const push = each ? (value?: unknown) => send(message(each, value), true) : undefined
    if (control) return control.task({ name, input: read(), signal, push, resolve, reject })
    const scope = define({ signal, ...(push && { push }) }, activation, { value: run })
    define(scope, "runId", runId)
    // A getter can throw. The transition has already committed, so it fails like the service would.
    void invoke(
      () => (service as Task<unknown, unknown, unknown>)(read(), scope as never),
      resolve,
      reject,
    ).catch(report)
  }
}
