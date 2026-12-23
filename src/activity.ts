import { install } from "./send.js"
import type { Rule, Flow } from "./automatic.js"
import { expand, choices, type Target } from "./graph.js"
import { manage } from "./lifetime.js"
import type { History } from "./scope.js"
import type { Node } from "./tree.js"
import type { Key } from "./actor.js"
import type { Stream, KeyedWatchKeys } from "./watch.js"
import {
  schedule,
  type Runner,
  type Lifetime as Owner,
  type Launch,
  type Control,
  type Task,
} from "./work.js"
import {
  forward,
  shape,
  skip,
  type Direct,
  type ChoiceOk,
  type One,
  type Route,
  type Quiet,
  type Reasons,
} from "./edge.js"
import {
  bind,
  runtime,
  rawBrowser,
  invalid,
  message,
  plain,
  type All,
  type Case,
  type Discriminant,
  type Event,
  type EventAt,
  type Surely,
  type Named,
  type Snapshot,
  type Variant,
} from "./model.js"
import type { Child, Exit, Join, Completions, Parallel, RegionReplies, Results } from "./child.js"
import type { Shape, State } from "./author.js"

declare const process: { env: { NODE_ENV?: string } }

type Lifetime = "cancel" | "finish"
export type Branch<S, E> = string | Direct<string | null> | Route<S, E, string | null, unknown>
export type Choice<S, E> = Branch<S, E> | readonly Branch<S, E>[]
/** Fields that the data always has. A string, list or function has none that can name an input. */
export type Field<S> = [S] extends [object]
  ? [Extract<S, readonly unknown[] | ((...args: never[]) => unknown)>] extends [never]
    ? keyof S & string
    : never
  : never
/** One outcome per string, or per value of the field that `by` names. */
export type Match<S, V> = [V] extends [string]
  ? string extends V
    ? never
    : { readonly by?: never; readonly match: { readonly [K in V]: Choice<S, K> } }
  : {
      [By in Discriminant<V>]: {
        readonly by: By
        readonly match: {
          readonly [K in Label<V, By>]: Choice<S, Matched<V, K, By>>
        }
      }
    }[Discriminant<V>]
export type By<J> = J extends { readonly by: infer B extends string } ? B : never
export type Label<V, B> = [B] extends [never]
  ? V & string
  : V extends unknown
    ? B extends keyof V
      ? V[B] & string
      : never
    : never
export type Matched<V, K, B> = [B] extends [never] ? V & K : Case<V, B, K>
export type Operation<S, V, Progress = { readonly each?: never }> = {
  readonly when?: (data: S) => boolean
  readonly key?: (data: S) => unknown
  readonly input?: keyof S & string
  readonly fail: Choice<S, unknown>
  readonly onUnsubscribe?: Lifetime
} & Progress &
  (
    | { readonly done: Choice<S, V>; readonly by?: never; readonly match?: never }
    | ({ readonly done?: never } & Match<S, V>)
  )

declare const service: unique symbol
export type Provider<Spec> = { readonly [service]: Spec }
export type ProviderOf<J> = J extends { spec: Provider<infer P> } ? P : {}
export type Failure<J> = J extends Provider<{ failure: infer E }> ? E : unknown

export interface Request<S, V, R = unknown, P = never> {
  readonly [expand]: (context: never) => void
  readonly kind: "task"
  readonly spec: R
  readonly result?: (source: S) => V
  readonly progress?: (source: S) => P
}
export interface Timer<C, S = never> {
  readonly [expand]: (context: never) => void
  readonly source?: (state: S) => void
  readonly kind: "timer"
  readonly next: C
}
export type Declaration = {
  readonly kind: "task" | "timer" | "watch" | "child" | "join" | "when" | "parallel"
}
export type Scheduled<S> =
  | Request<S, unknown, unknown, unknown>
  | Stream<S, unknown>
  | Timer<unknown, S>
  | Rule<unknown, S>
export type Handler<S> =
  | string
  | Direct<string | null>
  | { readonly to: string | null; map(data: S, payload: unknown): unknown }
export type Local<S> = Record<
  string,
  | Handler<S>
  | readonly Handler<S>[]
  | Scheduled<S>
  | { readonly kind: "child"; readonly source?: (state: S) => void }
  | Join
  | History
  | { readonly kind: "parallel" }
>
type TableRow<S extends Snapshot, E extends Event, From> = {
  readonly [T in E["type"]]?: Choice<From, Named<E, T>["data"]> | S["state"] | Scheduled<From>
} & Local<From>
export type Table<S extends Snapshot, E extends Event> = {
  readonly [F in S["state"]]:
    | TableRow<S, E, Variant<S, F>["data"]>
    | State<Variant<S, F>["data"], unknown>
}

type Success<T> = T extends { match: infer M } ? M[keyof M] : T extends { done: infer D } ? D : never
type WatchSuccess<T> = T extends { match: infer M }
  ? M[keyof M]
  : T extends { each: infer D }
    ? D
    : never
type OperationKeys =
  | "when"
  | "key"
  | "input"
  | "fail"
  | "onUnsubscribe"
  | "each"
  | "done"
  | "by"
  | "match"
  | typeof service
type WatchKeys<J> =
  | KeyedWatchKeys
  | typeof service
  | (J extends Provider<{ key: never }> ? "key" | "input" | "by" | "match" : never)
type Verify<Map, F extends string, From, J, V, P, O, R> = J extends { fail: infer X }
  ? [Exclude<keyof J, OperationKeys>] extends [never]
    ? ChoiceOk<Map, F, From, Failure<J>, O, R, X> extends true
      ? (
          J extends { each: infer Ep }
            ? ChoiceOk<Map, F, From, P, O, R, Ep>
            : [P] extends [never]
              ? true
              : false
        ) extends true
        ? J extends { match: infer M }
          ? [Exclude<keyof M, Label<V, By<J>>>] extends [never]
            ? All<
                {
                  [K in keyof M]: ChoiceOk<Map, F, From, Matched<V, K, By<J>>, O, R, M[K]>
                }[keyof M]
              > extends true
              ? unknown
              : {
                  match: {
                    [K in keyof M]: ChoiceOk<
                      Map,
                      F,
                      From,
                      Matched<V, K, By<J>>,
                      O,
                      R,
                      M[K]
                    > extends true
                      ? unknown
                      : never
                  }
                }
            : { match: Record<Exclude<keyof M, Label<V, By<J>>>, never> }
          : ChoiceOk<Map, F, From, V, O, R, Success<J>> extends true
            ? unknown
            : never
        : never
      : never
    : Record<Exclude<keyof J, OperationKeys>, never>
  : never
type VerifyWatch<Map, F extends string, From, J, V, O, R> = [Exclude<keyof J, WatchKeys<J>>] extends [
  never,
]
  ? (J extends { fail: infer X } ? ChoiceOk<Map, F, From, Failure<J>, O, R, X> : true) extends true
    ? J extends { match: infer M }
      ? [Exclude<keyof M, Label<V, By<J>>>] extends [never]
        ? All<
            {
              [K in keyof M]: ChoiceOk<Map, F, From, Matched<V, K, By<J>>, O, R, M[K]>
            }[keyof M]
          > extends true
          ? unknown
          : {
              match: {
                [K in keyof M]: ChoiceOk<Map, F, From, Matched<V, K, By<J>>, O, R, M[K]> extends true
                  ? unknown
                  : never
              }
            }
        : { match: Record<Exclude<keyof M, Label<V, By<J>>>, never> }
      : J extends { each: infer D }
        ? ChoiceOk<Map, F, From, V, O, R, D> extends true
          ? unknown
          : never
        : unknown
    : never
  : Record<Exclude<keyof J, WatchKeys<J>>, never>
// The keys of these are methods, so none of them can name an input.
type Bare =
  | string
  | number
  | bigint
  | boolean
  | symbol
  | readonly unknown[]
  | ((...args: never[]) => unknown)
/** Whether operation J selects an input from data without fields of its own. */
type Misnames<Site, D, J> = J extends { readonly input: string }
  ? Surely<Site, D, [Extract<D, Bare>] extends [never] ? false : true>
  : false
export type CheckActivity<Map, F extends string, From, C, O, R> =
  C extends Request<From, infer V, infer J, infer P>
    ? (Misnames<F, From, J> extends true ? never : Verify<Map, F, From, J, V, P, O, R>) extends infer E
      ? unknown extends E
        ? unknown
        : { spec: E }
      : never
    : C extends Stream<From, infer V, infer J>
      ? (
          Misnames<F, From, J> extends true ? never : VerifyWatch<Map, F, From, J, V, O, R>
        ) extends infer E
        ? unknown extends E
          ? unknown
          : { spec: E }
        : never
      : C extends Timer<infer D, From> | Rule<infer D, From>
        ? ChoiceOk<Map, F, From, void, O, R, D> extends true
          ? unknown
          : never
        : never

export type CellValues<T> = T[keyof T] extends infer R
  ? R extends unknown
    ? R[keyof R & string]
    : never
  : never
type HasDecl<Row> = Row extends unknown ? Extract<Row[keyof Row & string], Declaration> : never

export type KindOf<Row> = Row extends unknown
  ? Row[keyof Row & string] extends infer C
    ? C extends Declaration
      ? C["kind"]
      : never
    : never
  : never
export type Kinds<T> = KindOf<T[keyof T]>
export type ServiceKinds<T> = Exclude<Kinds<T>, "timer" | "when">

export type Keys<Row, Kind extends string> =
  Kind extends KindOf<Row>
    ? {
        [K in keyof Row & string]: Row[K] extends { readonly kind: Kind } ? K : never
      }[keyof Row & string]
    : never
export type RowEventKeys<Row> = [HasDecl<Row>] extends [never]
  ? keyof Row & string
  : { [K in keyof Row & string]: Row[K] extends Declaration ? never : K }[keyof Row & string]
export type RawNames<T, Kind extends string> = { [F in keyof T]: Keys<T[F], Kind> }[keyof T]
export type Names<T, Kind extends string = "task"> = Kind extends Kinds<T> ? RawNames<T, Kind> : never
export type Source<T, N, Kind extends string = "task"> = {
  [F in keyof T & string]: N extends Keys<T[F], Kind> ? F : never
}[keyof T & string]
export type Service<T, N, Kind extends string = "task"> = T[Source<T, N, Kind>][N &
  keyof T[Source<T, N, Kind>]]
export type RowReplies<Row> = [HasDecl<Row>] extends [never]
  ? never
  : {
      [K in keyof Row & string]: Row[K] extends Declaration
        ? Row[K] extends { readonly kind: "when" }
          ? EventAt<`${K}.when`, void>
          : Row[K] extends { readonly kind: "timer" }
            ? EventAt<`${K}.after`, void>
            : Row[K] extends Request<infer _S, infer V, infer J, infer P>
              ? | EventAt<`${K}.done`, V>
                | EventAt<`${K}.fail`, Failure<J>>
                | (J extends { each: unknown } ? EventAt<`${K}.each`, P> : never)
              : Row[K] extends Stream<infer _S, infer V, infer J>
                ? | (J extends { each: unknown } | { match: unknown } ? EventAt<`${K}.each`, V> : never)
                  | (J extends { fail: unknown } ? EventAt<`${K}.fail`, Failure<J>> : never)
                : Row[K] extends Child<infer M, infer D, infer _S, infer KBox, boolean>
                  ? {
                      [L in keyof D & string]: EventAt<`${K}.done.${L}`, Exit<M, L, KBox>>
                    }[keyof D & string]
                  : Row[K] extends Join<infer P, infer _D>
                    ? EventAt<`${K}.done`, Results<P>>
                    : Row[K] extends Parallel<infer P, unknown>
                      ? RegionReplies<P>
                      : never
        : never
    }[keyof Row & string]
type RowReplyNames<Row> = [HasDecl<Row>] extends [never]
  ? never
  : {
      [K in keyof Row & string]: Row[K] extends Declaration
        ? Row[K] extends { readonly kind: "when" }
          ? `${K}.when`
          : Row[K] extends { readonly kind: "timer" }
            ? `${K}.after`
            : Row[K] extends { readonly kind: "task"; readonly spec: infer J }
              ? `${K}.done` | `${K}.fail` | (J extends { readonly each: unknown } ? `${K}.each` : never)
              : Row[K] extends { readonly kind: "watch"; readonly spec: infer J }
                ? | (J extends { readonly each: unknown } | { readonly match: unknown }
                      ? `${K}.each`
                      : never)
                  | (J extends { readonly fail: unknown } ? `${K}.fail` : never)
                : Row[K] extends { readonly kind: "child"; readonly done: infer D }
                  ? `${K}.done.${keyof D & string}`
                  : Row[K] extends { readonly kind: "join" }
                    ? `${K}.done`
                    : Row[K] extends Parallel<infer P, unknown>
                      ? RegionReplies<P>["type"]
                      : never
        : never
    }[keyof Row & string]
export type ReplyNames<T> = [Kinds<T>] extends [never]
  ? never
  : { [F in keyof T]: RowReplyNames<T[F]> }[keyof T]
export type Replies<T> = [Kinds<T>] extends [never]
  ? never
  : { [F in keyof T]: RowReplies<T[F]> }[keyof T]
type PublicRow<Row> = { [K in keyof Row as Row[K] extends Declaration ? never : K]: Row[K] }
type TaskReplies<R, N extends string = Keys<R, "task">> = [N] extends [never]
  ? unknown
  : {
      [K in N as `${K}.done`]: R[K & keyof R] extends { spec: infer J } ? Success<J> : never
    } & {
      [K in N as `${K}.fail`]: R[K & keyof R] extends { spec: { fail: infer X } } ? X : never
    } & {
      [K in N as R[K & keyof R] extends { spec: { each: unknown } } ? `${K}.each` : never]: R[K &
        keyof R] extends { spec: { each: infer Ep } }
        ? Ep
        : never
    }
type WatchReplies<R, N extends string = Keys<R, "watch">> = [N] extends [never]
  ? unknown
  : {
      [
        K in N as R[K & keyof R] extends { spec: { each: unknown } | { match: unknown } }
          ? `${K}.each`
          : never
      ]: R[K & keyof R] extends { spec: infer J } ? WatchSuccess<J> : never
    } & {
      [K in N as R[K & keyof R] extends { spec: { fail: unknown } } ? `${K}.fail` : never]: R[K &
        keyof R] extends { spec: { fail: infer X } }
        ? X
        : never
    }
type TimerReplies<R, N extends string = Keys<R, "timer">> = [N] extends [never]
  ? unknown
  : { [K in N as `${K}.after`]: R[K & keyof R] extends Timer<infer C> ? C : never }
type ChildReplies<R, C extends { event: string; target: unknown } = Completions<R>> = [C] extends [
  never,
]
  ? unknown
  : { [E in C as E["event"]]: E["target"] }
type WhenReplies<R, N extends string = Keys<R, "when">> = [N] extends [never]
  ? unknown
  : { [K in N as `${K}.when`]?: R[K & keyof R] extends Rule<infer C> ? C : never }
type RegionRoutes<R> = R extends { readonly "(regions)": Parallel<infer P, infer D> }
  ? { [E in RegionReplies<P> as E["type"]]: Quiet & Route<unknown, E["data"], null, D> }
  : unknown
export type RowOf<R> =
  HasDecl<R> extends infer D extends Declaration
    ? [D] extends [never]
      ? R
      : PublicRow<R> &
          ([Extract<D["kind"], "child" | "join">] extends [never] ? unknown : ChildReplies<R>) &
          ("task" extends D["kind"] ? TaskReplies<R> : unknown) &
          ("watch" extends D["kind"] ? WatchReplies<R> : unknown) &
          ("timer" extends D["kind"] ? TimerReplies<R> : unknown) &
          ("when" extends D["kind"] ? WhenReplies<R> : unknown) &
          ("parallel" extends D["kind"] ? RegionRoutes<R> : unknown)
    : R
export type RowAt<T, F> = F extends keyof T ? RowOf<T[F]> : never
/** The branches an event or activity can take. */
export type Branches<C, IncludeWhen extends boolean> = One<
  C extends { readonly kind: "task"; readonly spec: infer J }
    ? | Success<J>
      | (J extends { each: infer Ep } ? Ep : never)
      | (J extends { fail: infer X } ? X : never)
    : C extends { readonly kind: "watch"; readonly spec: infer J }
      ? WatchSuccess<J> | (J extends { fail: infer X } ? X : never)
      : C extends { readonly kind: "timer"; readonly next: infer D }
        ? D
        : C extends { readonly kind: "when"; readonly next: infer D }
          ? IncludeWhen extends true
            ? D
            : never
          : C extends { readonly kind: "child"; readonly done: infer D }
            ? D[keyof D]
            : C extends { readonly kind: "join"; readonly done: infer D }
              ? D
              : C
>
export type AllBranches<T, IncludeWhen extends boolean> = Branches<CellValues<T>, IncludeWhen>
// A rejected rule tries the next rule. Only dispatched edges can refuse the input.
export type Refusals<T> = Reasons<AllBranches<T, false>>
export type Selected<Row, N, Kind extends "task" | "watch", V, Fallback> = N extends keyof Row
  ? Row[N] extends { kind: Kind; spec: infer J extends { match: unknown } }
    ? J["match"][Label<V, By<J>> & keyof J["match"]]
    : Fallback
  : Fallback
export type Select<Row, E, Fallback> = E extends {
  readonly type: `${infer N}.done`
  readonly data: infer V
}
  ? Selected<Row, N, "task", V, Fallback>
  : E extends {
        readonly type: `${infer N}.each`
        readonly data: infer V
      }
    ? Selected<Row, N, "watch", V, Fallback>
    : Fallback

type Job = Owner & {
  readonly [runtime]: typeof manage
  readonly [bind]: (options: Bindings) => Runner
  readonly name: string
  readonly key: ((data: unknown) => unknown) | undefined
  readonly when?: ((data: unknown) => boolean) | undefined
}
export type TaskPlan = Job & {
  readonly kind: "task"
  readonly release?: string
  readonly input: string | undefined
  readonly done: string
  readonly fail: string
  readonly each?: string | undefined
  readonly onUnsubscribe: Lifetime
}
export type WatchPlan = Job & {
  readonly kind: "watch"
  readonly input: string | undefined
  readonly keys: ((data: unknown) => Iterable<Key>) | undefined
  readonly each: string | undefined
  readonly fail: string | undefined
}
export type TimerPlan = Job & {
  readonly kind: "timer"
  readonly ms?: number
  readonly debounce?: true
  readonly event: string
}
export type ChildModel = { readonly plans: readonly Plan[]; readonly states: readonly string[] }
export type ChildPlan = {
  readonly members: readonly {
    readonly name: string
    readonly model: ChildModel
    readonly done: Readonly<Record<string, readonly { to: string | null; mapped: boolean }[]>>
  }[]
  readonly keeps: (state: string) => boolean
  readonly from: ReadonlySet<string>
  readonly when?: ((data: unknown) => boolean) | undefined
  readonly keys?: ((data: unknown) => Iterable<Key>) | undefined
  readonly kind: "child"
  readonly replies: readonly string[]
  readonly finish: (results: Record<string, Node>, key?: Key) => Event
  readonly name: string
  readonly [runtime]?: never
}
/** The regions of a state. Each one runs the plans of its own machine. */
export type ParallelPlan = {
  readonly kind: "parallel"
  readonly members: readonly { readonly name: string; readonly model: ChildModel }[]
  readonly [runtime]?: never
}
export type Plan = TaskPlan | WatchPlan | TimerPlan | ChildPlan | ParallelPlan

export type Outcome = Choice<unknown, unknown>
export type Row = Record<
  string,
  (Outcome & { [expand]?: never }) | { [expand]: (context: Context) => void }
> & {
  readonly [shape]?: Shape
}
type SuccessCases =
  | { done: Outcome; by?: never; match?: never }
  | { done?: never; by?: string; match: Record<string, Outcome> }
type Entry = {
  event: string
  owner?: object
  /** What a bare destination receives: a child's data on exit, or a task's result. */
  gives?: "child" | "result"
} & (
  | { choice: Outcome; by?: never; match?: never }
  | { by?: string | undefined; match: Record<string, Outcome>; choice?: never }
)
export type Context = {
  flow: Flow
  events: Set<string>
  route: (
    event: string,
    branches: readonly Target[],
  ) => (state: Snapshot, payload?: unknown) => import("./graph.js").Result
  scope?: ReadonlySet<string> | undefined
  state: string
  name: string
  timers: TimerPlan[]
  jobs: (TaskPlan | WatchPlan | ChildPlan | ParallelPlan)[]
  replies: Map<string, object>
  states: Map<string, Row>
  resolve?: (name: string) => string
  add: (event: string, branches: readonly Target[]) => void
}

/** Resolve single-state vs group ownership. */
export function lifetime(plan: Owner): Owner {
  return plan.keep ? { keep: plan.keep } : { state: plan.state! }
}

// A declaration owns its reply names. Lower them to ordinary routes here so
// pure machines never load service result matching or ownership checks.
export function reply(context: Context, entry: Entry) {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const { replies, scope, states, resolve, state, add } = context
  const { event, by, choice, match } = entry
  if (!production) {
    const owner = entry.owner ?? scope ?? entry
    const prev = replies.get(event)
    if (prev && prev !== owner) invalid(`Duplicate activity "${event}"`)
    replies.set(event, owner)
  } else replies.set(event, entry)
  const cases = match ? Object.entries(match) : [[undefined, choice] as const]
  if (!production && !cases.length) invalid(`No targets at ${state}.${event}`)
  add(
    event,
    cases.flatMap(([label, outcome]) =>
      choices(outcome, production ? "" : state + "." + event).map<Target>(
        ({ to: dest, map: reduce }) => {
          const to = dest === null ? null : (resolve?.(dest) ?? dest)
          const target = states.get(to ?? state)?.[shape]
          return {
            to,
            map(data, payload) {
              if (label !== undefined) {
                const actual = by === undefined ? payload : (payload as Record<string, unknown>)[by]
                if (actual !== label) return skip
              }
              if (reduce) return reduce(data, payload)
              // A bare schema on other activities parses the latest data, even when a task has a result.
              if (target?.parse && entry.gives !== "child") return forward(data)
              return target && entry.gives ? forward(payload) : undefined
            },
          }
        },
      ),
    ),
  )
}

// A missing field of a plain record selects undefined, never a property on Object.prototype.
// A class instance or a Map keeps its getters on its own prototype.
export function select(data: unknown, input: string): unknown {
  return plain(data) && !Object.hasOwn(data, input)
    ? undefined
    : (data as Record<string, unknown>)[input]
}

type Declare<V> = <S, const R extends Operation<S, V>>(spec: R) => Request<S, V, R>
type DeclareProgress<V, P> = <S, const R extends Operation<S, V, { readonly each: Choice<S, P> }>>(
  spec: R,
) => Request<S, V, R, P>
/** A direct done destination can infer the result from its trusted fields. */
export function task<V>(): Declare<V>
export function task<V, P>(): DeclareProgress<V, P>
export function task<S, const R extends Operation<S, void>>(spec: R): Request<S, never, R>
export function task(spec?: unknown): unknown {
  if (spec === undefined) return task
  const has = Object.hasOwn
  if (
    !spec ||
    typeof spec !== "object" ||
    !has(spec, "fail") ||
    has(spec, "done") === has(spec, "match")
  )
    invalid("Task needs fail and exactly one of done or match")
  return request(spec, { bind: bindTask })
}

export function request(spec: object, options: { bind: TaskPlan[typeof bind]; release?: true }) {
  const job = spec as {
    when?: (data: unknown) => boolean
    key?: (data: unknown) => unknown
    input?: string
    each?: Outcome
    fail: Outcome
    onUnsubscribe?: Lifetime
  } & SuccessCases
  return {
    kind: "task",
    spec,
    [expand](context: Context) {
      const { name, jobs, state, scope } = context
      install(context)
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
        ...(typeof job.done === "string" && { gives: "result" as const }),
        ...(job.match ? { by: job.by, match: job.match } : { choice: job.done }),
      })
      reply(context, { event: fail, choice: job.fail })
      if (each) reply(context, { event: each, choice: job.each! })
      if (scope?.size) return
      jobs.push(
        Object.freeze({
          ...(scope ? { keep: (state: string) => scope.has(state) } : { state }),
          name,
          kind: "task",
          [runtime]: manage,
          [bind]: options.bind,
          ...(options.release && { release: name + ".release" }),
          input,
          when,
          key,
          done,
          fail,
          each,
          onUnsubscribe: job.onUnsubscribe ?? "cancel",
        }),
      )
    },
  }
}

/** Start a deadline on entry. Leaving the state cancels it. */
export function after<S, const C extends Choice<S, void>>(
  ms: number,
  target:
    | C
    | {
        readonly when?: (data: S) => boolean
        readonly key?: (data: S) => unknown
        readonly next: C
      },
): Timer<C, S>
export function after(
  ms: number,
  options:
    | Outcome
    | {
        when?: (data: unknown) => boolean
        key?: (data: unknown) => unknown
        next: Outcome
      },
): unknown {
  const keyed = options && typeof options === "object" && "next" in options
  return delay(keyed ? options.next : options, {
    key: keyed ? options.key : undefined,
    when: keyed ? options.when : undefined,
    ms,
  })
}

type Delay = Pick<TimerPlan, "key" | "when" | "debounce"> & { ms: number }
function bindTimer(this: TimerPlan & Delay): Runner {
  const { event, ms } = this
  return {
    ...this,
    onUnsubscribe: "cancel",
    run(_, { signal, parent, send }) {
      schedule(ms, { signal, clock: parent.clock, fire: () => send(message(event)) })
    },
  }
}

export function delay(next: Outcome, spec: Delay) {
  const { ms } = spec
  if (!Number.isFinite(ms) || ms < 0) throw new RangeError(`Invalid delay: ${ms} ms`)
  return timer(next, { ...spec, [bind]: bindTimer })
}

export function timer(
  next: Outcome,
  spec: Pick<TimerPlan, typeof bind | "key" | "when" | "debounce" | "ms">,
) {
  if (next === undefined) invalid("Deadline needs a delay and a destination")
  return {
    kind: "timer",
    next,
    [expand](context: Context) {
      const { name, timers, state, scope } = context
      const event = name + ".after"
      reply(context, { event, choice: next })
      if (scope?.size) return
      timers.push(
        Object.freeze({
          ...(scope ? { keep: (state: string) => scope.has(state) } : { state }),
          name,
          kind: "timer",
          [runtime]: manage,
          ...spec,
          event,
        }),
      )
    },
  }
}

export type Services = {
  readonly initial?: unknown
  readonly tasks?: object | undefined
  readonly watch?: object | undefined
  readonly onOutput?: unknown
  readonly onError?: unknown
  readonly children?: Readonly<Record<string, Services | undefined>> | undefined
}
export type Bindings = {
  parent: Launch["parent"]
  services: Map<string, unknown>
  watches: Map<string, unknown>
  control: Control | undefined
}

export function takeTask(services: Map<string, unknown>, name: string) {
  const service = services.get(name)
  if (typeof service !== "function") invalid(`Missing task for "${name}"`)
  services.delete(name)
  return service
}

export function takeWatch(watches: Map<string, unknown>, name: string) {
  const fn = watches.get(name)
  if (typeof fn !== "function") invalid(`Missing watch for "${name}"`)
  watches.delete(name)
  return fn as (input: unknown, channel: object) => unknown
}

export function validKey(key: unknown): key is Key {
  return (
    typeof key === "string" ||
    typeof key === "bigint" ||
    (typeof key === "number" && Number.isFinite(key))
  )
}

export function selectKeys(read: (data: unknown) => Iterable<Key>, data: unknown): Set<Key> {
  const ids = new Set<Key>()
  for (const id of read(data)) {
    if (!validKey(id)) invalid("Work keys must be strings, finite numbers or bigints")
    ids.add(id)
  }
  return ids
}

export async function invoke(
  call: () => unknown,
  resolve: (value: unknown) => void,
  reject: (error: unknown) => void,
) {
  let value: unknown
  try {
    value = await call()
  } catch (error) {
    return reject(error)
  }
  resolve(value)
}

function bindTask(this: TaskPlan, { services, control }: Bindings): Runner {
  const { name, input, done, fail, each } = this
  const service = control ? undefined : takeTask(services, name)
  return {
    ...this,
    taskName: name,
    run(data, { signal, send, parent }) {
      const read = () => (input === undefined ? data : select(data, input))
      const resolve = (value: unknown) => send(message(done, value))
      const reject = (error: unknown) => send(message(fail, error))
      const push = each ? (value?: unknown) => send(message(each, value), { stream: true }) : undefined
      if (control) return control.task({ name, input: read(), signal, push, resolve, reject })
      const scope = push ? { signal, push } : { signal }
      // A getter can throw. The transition has already committed, so it fails like the service would.
      void invoke(
        () => (service as Task<unknown, unknown, unknown>)(read(), scope as never),
        resolve,
        reject,
      ).catch(parent.report)
    },
  }
}
