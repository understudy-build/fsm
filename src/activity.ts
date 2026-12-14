import type { Handles } from "./tree.js"
import { schedule, type Runner, type Launch, type Control, type Task } from "./work.js"
import { shape, type Body, type Check, type ChoiceOf, type Route } from "./edge.js"
import { invalid, type Tagged, type Variant } from "./model.js"
import type { Child, Join, Completions } from "./child.js"
import type { Shape } from "./author.js"

type Lifetime = "cancel" | "finish"
type Label<V> = V extends string ? V : V extends Tagged ? V["_tag"] : never
export type Branch<S, E> = string | Route<S, E, string | null, Body>
type Choice<S, E> = Branch<S, E> | readonly Branch<S, E>[]
type Operation<S, V> = {
  readonly key?: (state: S) => unknown
  readonly input?: Exclude<keyof S & string, "_tag">
  readonly fail: Choice<S, unknown>
  readonly onUnsubscribe?: Lifetime
} & (
  | { readonly done: Choice<S, V>; readonly match?: never }
  | ([V] extends [string | Tagged]
      ? string extends Label<V>
        ? never
        : {
            readonly done?: never
            readonly match: { [K in Label<V>]: Choice<S, Extract<V, K | { _tag: K }>> }
          }
      : never)
)

export type Request<S, V, R = unknown> = {
  readonly expand: (context: never) => void
  readonly kind: "task"
  readonly spec: R
  readonly result?: (source: S) => V
}
export type Timer<C, S = never> = {
  readonly expand: (context: never) => void
  readonly source?: (state: S) => void
  readonly kind: "timer"
  readonly next: C
}
export type Declaration = { readonly kind: "task" | "timer" | "child" | "join" }
export type Scheduled<S> = Request<S, unknown> | Timer<Choice<S, void>, S>
export type Handler<S> = string | { readonly to: string | null; map(state: S, event: unknown): Body }
export type Local<S> = Record<string, Handler<S> | readonly Handler<S>[] | Scheduled<S> | Child | Join>
export type Table<S extends Tagged, E extends Tagged, O, R, D extends Tagged> = {
  readonly [F in S["_tag"]]: {
    readonly [T in E["_tag"]]?:
      | ChoiceOf<D, Variant<S, F>, Variant<E, T>, O, R>
      | S["_tag"]
      | Scheduled<Variant<S, F>>
  } & Local<Variant<S, F>>
}

type Success<T> = T extends { match: infer M } ? M[keyof M] : T extends { done: infer D } ? D : never
type Valid<S extends Tagged, From extends Tagged, C, V, O, R> =
  C extends ChoiceOf<S, From, V, O, R> ? Check<S, C, From["_tag"]> : never
type Verify<S extends Tagged, From extends Tagged, J, V, O, R> = J extends { fail: infer X }
  ? Record<Exclude<keyof J, keyof Operation<From, V>>, never> &
      Valid<S, From, X, unknown, O, R> &
      (J extends { match: infer M }
        ? {
            match: Record<Exclude<keyof M, Label<V>>, never> & {
              [K in keyof M]: Valid<S, From, M[K], Extract<V, K | { _tag: K }>, O, R>
            }
          }
        : Valid<S, From, Success<J>, V, O, R>)
  : never

export type CheckActivity<S extends Tagged, From extends Tagged, C, O, R> =
  C extends Request<From, infer V, infer J>
    ? { spec: Verify<S, From, J, V, O, R> }
    : C extends Timer<infer D, From>
      ? Valid<S, From, D, void, O, R>
      : never

export type Keys<Row, Kind extends string> = {
  [K in keyof Row & string]: Row[K] extends { kind: Kind } ? K : never
}[keyof Row & string]
export type Names<T, Kind extends string = "task"> = {
  [F in keyof T]: Keys<T[F], Kind>
}[keyof T]
export type Source<T, N> = {
  [F in keyof T & string]: N extends Keys<T[F], "task"> ? F : never
}[keyof T & string]
type Service<T, N> = T[Source<T, N>][N & keyof T[Source<T, N>]]
export type TaskInput<S, T, N> =
  Service<T, N> extends { spec: { input: infer K extends keyof S } } ? S[K] : S
type Value<J> = J extends Request<infer _S, infer V> ? V : never
type SuccessEvent<N extends string, V> = { readonly _tag: `${N}.done` } & ([V] extends [void]
  ? unknown
  : { readonly value: V })
export type Replies<T> =
  | { [F in keyof T]: Completions<T[F]>["event"] }[keyof T]
  | {
      [N in Names<T>]:
        | SuccessEvent<N, Value<Service<T, N>>>
        | { readonly _tag: `${N}.fail`; readonly error: unknown }
    }[Names<T>]
  | {
      [N in Names<T, "timer">]: { readonly _tag: `${N}.after` }
    }[Names<T, "timer">]
export type Manual<E, T> = Exclude<E, { readonly _tag: Replies<T>["_tag"] }>
export type Events<Row> = { [K in keyof Row as Row[K] extends Declaration ? never : K]: Row[K] }
export type Rows<T> = {
  [F in keyof T]: Events<T[F]> & {
    [C in Completions<T[F]> as C["event"]["_tag"]]: C["target"]
  } & {
    [N in Keys<T[F], "task"> as `${N}.done`]: T[F][N] extends { spec: infer J } ? Success<J> : never
  } & {
    [N in Keys<T[F], "task"> as `${N}.fail`]: T[F][N] extends { spec: { fail: infer X } } ? X : never
  } & {
    [N in Keys<T[F], "timer"> as `${N}.after`]: T[F][N] extends Timer<infer C> ? C : never
  }
}
export type Selected<Row, N, V, Fallback> = N extends keyof Row
  ? Row[N] extends { kind: "task"; spec: { match: infer M } }
    ? M[Label<V> & keyof M]
    : Fallback
  : Fallback
export type Select<Row, Event, Fallback> = Event extends {
  readonly _tag: `${infer N}.done`
  readonly value: infer V
}
  ? Selected<Row, N, V, Fallback>
  : Fallback

type Job = {
  readonly state: string
  readonly bind: (options: Bindings) => Runner
  readonly name: string
  readonly key: ((state: Tagged) => unknown) | undefined
}
export type TaskPlan = Job & {
  readonly kind: "task"
  readonly input: string | undefined
  readonly done: string
  readonly fail: string
  readonly onUnsubscribe: Lifetime
}
export type TimerPlan = Job & {
  readonly kind: "timer"
  readonly ms: number
  readonly event: string
}
export type ChildModel = { readonly plans: readonly Plan[]; readonly states: readonly string[] }
export type ChildPlan = {
  readonly members: readonly {
    readonly name: string
    readonly model: ChildModel
    readonly done: Readonly<Record<string, string>>
  }[]
  readonly keeps: (tag: string) => boolean
  readonly from: ReadonlySet<string>
  readonly kind: "child"
  readonly replies: readonly string[]
  readonly name: string
  readonly bind: (options: Bindings) => Runner
}
export type Plan = TaskPlan | TimerPlan | ChildPlan

type Outcome = Choice<Tagged, unknown>
export type Row = Record<string, Outcome | { expand: (context: Context) => void }> & {
  readonly [shape]?: Shape
}
type SuccessCases = { done: Outcome; match?: never } | { done?: never; match: Record<string, Outcome> }
export type Entry = { owner?: ReadonlySet<string> } & (
  | { choice: Outcome; field?: "value" | "error" | null; match?: never }
  | { field: "value"; match: Record<string, Outcome>; choice?: never }
)
export type Context = {
  children: Map<string, { name: string; owner: (context: Context) => void; from: Set<string> }>
  state: string
  name: string
  timers: TimerPlan[]
  jobs: (TaskPlan | ChildPlan)[]
  reply: (event: string, entry: Entry) => void
}

type Declare<V> = <S, const R extends Operation<S, V>>(spec: R) => Request<S, V, R>
/** Name the service with its row key. Omit the result type for a void task. */
export function task<V>(): Declare<V>
export function task<S, const R extends Operation<S, void>>(spec: R): Request<S, void, R>
export function task(spec?: unknown): unknown {
  if (spec === undefined) return task
  if (
    !spec ||
    typeof spec !== "object" ||
    !Object.hasOwn(spec, "fail") ||
    Object.hasOwn(spec, "done") === Object.hasOwn(spec, "match")
  )
    invalid("Task needs fail and exactly one of done or match")
  const job = spec as {
    key?: (state: Tagged) => unknown
    input?: string
    fail: Outcome
    onUnsubscribe?: Lifetime
  } & SuccessCases
  return {
    kind: "task",
    spec,
    expand({ state, name, jobs, reply }: Context) {
      const done = name + ".done",
        fail = name + ".fail"
      reply(
        done,
        job.match ? { field: "value", match: job.match } : { field: "value", choice: job.done },
      )
      reply(fail, { choice: job.fail, field: "error" })
      jobs.push(
        Object.freeze({
          state,
          name,
          kind: "task",
          bind: bindTask,
          input: job.input,
          key: job.key,
          done,
          fail,
          onUnsubscribe: job.onUnsubscribe ?? "cancel",
        }),
      )
    },
  }
}

/** Start a deadline on entry. Leaving the state cancels it. */
export function after<S, const C extends Choice<S, void>>(ms: number, next: C): Timer<C, S>
export function after<S, const C extends Choice<S, void>>(
  ms: number,
  options: { key: (state: S) => unknown; next: C },
): Timer<C, S>
export function after(
  ms: number,
  options: Choice<Tagged, unknown> | { key: (state: Tagged) => unknown; next: Choice<Tagged, unknown> },
): unknown {
  const keyed = options && typeof options === "object" && "next" in options
  const next = keyed ? options.next : options
  const key = keyed ? options.key : undefined
  if (!Number.isFinite(ms) || ms < 0) throw new RangeError(`Invalid delay: ${ms} ms`)
  if (next === undefined) invalid("Deadline needs a delay and a destination")
  return {
    kind: "timer",
    next,
    expand({ state, name, timers, reply }: Context) {
      const event = name + ".after"
      reply(event, { choice: next, field: null })
      timers.push(Object.freeze({ state, name, kind: "timer", bind: bindTimer, ms, event, key }))
    },
  }
}

export type Services = {
  readonly tasks?: object
  readonly onOutput?: unknown
  readonly children?: Record<string, Services>
}
type Bindings = {
  parent: Launch["parent"]
  handles: Handles
  children: Map<string, Services> | undefined
  services: Map<string, unknown>
  control: Control | undefined
}

export function takeTask(services: Map<string, unknown>, name: string) {
  const service = services.get(name)
  if (typeof service !== "function") invalid(`Missing task for "${name}"`)
  services.delete(name)
  return service
}

function bindTask(this: TaskPlan, { services, control }: Bindings): Runner {
  const { name, input, done, fail } = this
  const service = control ? undefined : takeTask(services, name)
  return {
    ...this,
    run(source, { signal, send, parent }) {
      const data =
        input === undefined
          ? source
          : Object.hasOwn(source, input)
            ? (source as Record<string, unknown>)[input]
            : undefined
      const resolve = (value: unknown) =>
        send({ _tag: done, ...(value === undefined ? {} : { value }) })
      const reject = (error: unknown) => {
        const event = { _tag: fail, error }
        send(event)
      }
      if (control) return control.task({ name, input: data, signal, resolve, reject })
      async function invoke() {
        let value: unknown
        try {
          value = await (service as Task<unknown, unknown>)(data, { signal })
        } catch (error) {
          return reject(error)
        }
        resolve(value)
      }
      void invoke().catch(parent.report)
    },
  }
}

function bindTimer(this: TimerPlan): Runner {
  const { event, ms } = this
  return {
    ...this,
    onUnsubscribe: "cancel",
    run(_, { signal, parent, send }) {
      schedule(ms, { signal, clock: parent.clock, fire: () => send({ _tag: event }) })
    },
  }
}
