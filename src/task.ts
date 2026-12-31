import type { Provider, Choice } from "./activity.js"
import type { DataType } from "./data.js"
import type { expand } from "./graph.js"
import type { Problem } from "./model.js"
import {
  type Settings,
  type Operation,
  type MissingProgress,
  request,
  bindTask,
} from "./request.js"

export interface Request<in S, out V, out R = unknown, out P = never> {
  readonly [expand]: (context: never) => void
  readonly kind: "task"
  readonly spec: R
  readonly result?: (source: S) => V
  readonly progress?: (source: S) => P
}

type WithProgress<V, P> = { readonly result: DataType<V>; readonly progress: DataType<P> }
type MissingEach = "Handle progress with 'each' or pass only f.data<Result>"

/** With a mapper or match, name the service result. A direct success infers it. */
export function task<S, const R>(
  spec: Settings<S, R> & Operation<NoInfer<S>, void, R>,
): Request<S, never, R & Provider<{ infer: true }>>
export function task<V, S, P, const R, const M, const B extends string = never>(
  types:
    | (DataType<V> & (NoInfer<R> extends { each: unknown } ? Problem<MissingProgress> : unknown))
    | (WithProgress<V, P> &
        // R is unknown until TypeScript reads the mappers of the spec.
        (unknown extends R
          ? unknown
          : NoInfer<R> extends { each: unknown }
            ? unknown
            : Problem<MissingEach>)),
  spec: Settings<S, R> &
    Operation<NoInfer<S>, V, R, M, B, { readonly each?: Choice<NoInfer<S>, P> }>,
): Request<S, V, R, R extends { each: unknown } ? P : never>
export function task(source: unknown, options?: unknown): unknown {
  const spec = options ?? source
  return request(spec, { bind: bindTask, unbound: options === undefined })
}

export type { Provider } from "./activity.js"
export type { TaskOf } from "./derive.js"
export type { Task, TaskScope, Tasks, TasksOf } from "./work.js"
