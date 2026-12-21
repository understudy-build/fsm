import { install } from "./request.js"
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
  shape,
  skip,
  type Body,
  type ChoiceOk,
  type Mapped,
  type One,
  type Route,
  type Reasons,
} from "./edge.js"
import { bind, runtime, rawBrowser, invalid, type StateOf, type Tagged, type Variant } from "./model.js"
import type { Child, Join, Completions, Results } from "./child.js"
import type { Shape } from "./author.js"

declare const process: { env: { NODE_ENV?: string } }

type Lifetime = "cancel" | "finish"
export type Label<V> = V extends string ? V : V extends Tagged ? V["_tag"] : never
export type Matched<V, K> = V extends Tagged ? V & { readonly _tag: K } : V & K
export type Branch<S, E> = string | Route<S, E, string | null, Body>
export type Choice<S, E> = Branch<S, E> | readonly Branch<S, E>[]
export type Operation<S, V, P = never> = {
  readonly when?: (state: S) => boolean
  readonly key?: (state: S) => unknown
  readonly input?: Exclude<keyof S & string, "_tag">
  readonly fail: Choice<S, unknown>
  readonly onUnsubscribe?: Lifetime
} & ([P] extends [never] ? { readonly each?: never } : { readonly each: Choice<S, P> }) &
  (
    | { readonly done: Choice<S, V>; readonly match?: never }
    | ([V] extends [string | Tagged]
        ? string extends Label<V>
          ? never
          : {
              readonly done?: never
              readonly match: { [K in Label<V>]: Choice<S, Matched<V, K>> }
            }
        : never)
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
export type Declaration = { readonly kind: "task" | "timer" | "watch" | "child" | "join" | "when" }
export type Scheduled<S> =
  | Request<S, unknown, unknown, unknown>
  | Stream<S, unknown>
  | Timer<unknown, S>
  | Rule<unknown, S>
export type Handler<S> = string | { readonly to: string | null; map(state: S, event: unknown): Body }
export type Local<S> = Record<
  string,
  | import("./request.js").Start
  | Handler<S>
  | readonly Handler<S>[]
  | Scheduled<S>
  | { readonly kind: "child"; readonly source?: (state: S) => void }
  | Join
  | History
>
type TableRow<S extends Tagged, E extends Tagged, From extends Tagged> = {
  readonly [T in E["_tag"]]?:
    | Choice<From, Variant<E, T>>
    | S["_tag"]
    | Scheduled<From>
    | import("./request.js").Start
} & Local<From>
export type Table<S extends Tagged, E extends Tagged> = {
  readonly [F in S["_tag"]]: TableRow<S, E, Variant<S, F>>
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
  | "match"
  | typeof service
type WatchKeys<J> =
  | KeyedWatchKeys
  | typeof service
  | (J extends Provider<{ key: never }> ? "key" | "input" | "match" : never)
type Verify<Map, F extends string, From extends Tagged, J, V, P, O, R> = J extends { fail: infer X }
  ? [Exclude<keyof J, OperationKeys>] extends [never]
    ? ChoiceOk<Map, F, From, Failure<J>, O, R, X> extends true
      ? (
          [P] extends [never]
            ? true
            : J extends { each: infer Ep }
              ? ChoiceOk<Map, F, From, P, O, R, Ep>
              : false
        ) extends true
        ? J extends { match: infer M }
          ? [Exclude<keyof M, Label<V>>] extends [never]
            ? [
                {
                  [K in keyof M]: ChoiceOk<Map, F, From, Matched<V, K>, O, R, M[K]>
                }[keyof M],
              ] extends [true]
              ? unknown
              : {
                  match: {
                    [K in keyof M]: ChoiceOk<Map, F, From, Matched<V, K>, O, R, M[K]> extends true
                      ? unknown
                      : never
                  }
                }
            : { match: Record<Exclude<keyof M, Label<V>>, never> }
          : ChoiceOk<Map, F, From, V, O, R, Success<J>> extends true
            ? unknown
            : never
        : never
      : never
    : Record<Exclude<keyof J, OperationKeys>, never>
  : never
type VerifyWatch<Map, F extends string, From extends Tagged, J, V, O, R> = [
  Exclude<keyof J, WatchKeys<J>>,
] extends [never]
  ? (J extends { fail: infer X } ? ChoiceOk<Map, F, From, Failure<J>, O, R, X> : true) extends true
    ? J extends { match: infer M }
      ? [Exclude<keyof M, Label<V>>] extends [never]
        ? [
            {
              [K in keyof M]: ChoiceOk<Map, F, From, Matched<V, K>, O, R, M[K]>
            }[keyof M],
          ] extends [true]
          ? unknown
          : {
              match: {
                [K in keyof M]: ChoiceOk<Map, F, From, Matched<V, K>, O, R, M[K]> extends true
                  ? unknown
                  : never
              }
            }
        : { match: Record<Exclude<keyof M, Label<V>>, never> }
      : J extends { each: infer D }
        ? ChoiceOk<Map, F, From, V, O, R, D> extends true
          ? unknown
          : never
        : unknown
    : never
  : Record<Exclude<keyof J, WatchKeys<J>>, never>
export type CheckActivity<Map, F extends string, From extends Tagged, C, O, R> =
  C extends Request<From, infer V, infer J, infer P>
    ? Verify<Map, F, From, J, V, P, O, R> extends infer E
      ? unknown extends E
        ? unknown
        : { spec: E }
      : never
    : C extends Stream<From, infer V, infer J>
      ? VerifyWatch<Map, F, From, J, V, O, R> extends infer E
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

export type Keys<Row, Kind extends string> = [
  Extract<Row[keyof Row & string], { readonly kind: Kind }>,
] extends [never]
  ? never
  : {
      [K in keyof Row & string]: Row[K] extends { readonly kind: Kind } ? K : never
    }[keyof Row & string]
export type RowEventKeys<Row> = [HasDecl<Row>] extends [never]
  ? keyof Row & string
  : { [K in keyof Row & string]: Row[K] extends Declaration ? never : K }[keyof Row & string]
export type RawNames<T, Kind extends string> = { [F in keyof T]: Keys<T[F], Kind> }[keyof T]
export type Names<T, Kind extends string = "task"> = [
  Extract<CellValues<T>, { readonly kind: Kind }>,
] extends [never]
  ? never
  : RawNames<T, Kind>
export type Source<T, N, Kind extends string = "task"> = {
  [F in keyof T & string]: N extends Keys<T[F], Kind> ? F : never
}[keyof T & string]
export type Service<T, N, Kind extends string = "task"> = T[Source<T, N, Kind>][N &
  keyof T[Source<T, N, Kind>]]
type SuccessEvent<N extends string, V> = { readonly _tag: `${N}.done` } & ([V] extends [void]
  ? unknown
  : { readonly value: V })
type ProgressEvent<N extends string, V> = { readonly _tag: `${N}.each` } & ([V] extends [void]
  ? unknown
  : { readonly value: V })
export type RowReplies<Row> = [HasDecl<Row>] extends [never]
  ? never
  : {
      [K in keyof Row & string]: Row[K] extends Declaration
        ? Row[K] extends { readonly kind: "when" }
          ? { readonly _tag: `${K}.when` }
          : Row[K] extends { readonly kind: "timer" }
            ? { readonly _tag: `${K}.after` }
            : Row[K] extends Request<infer _S, infer V, infer J, infer P>
              ? | SuccessEvent<K, V>
                | { readonly _tag: `${K}.fail`; readonly error: Failure<J> }
                | ([P] extends [never] ? never : ProgressEvent<K, P>)
              : Row[K] extends Stream<infer _S, infer V, infer J>
                ? | (J extends { each: unknown } | { match: unknown } ? ProgressEvent<K, V> : never)
                  | (J extends { fail: unknown }
                      ? { readonly _tag: `${K}.fail`; readonly error: Failure<J> }
                      : never)
                : Row[K] extends Child<infer M, infer D, infer _S, infer KBox, boolean>
                  ? [KBox] extends [never]
                    ? {
                        [L in keyof D & string]: Extract<StateOf<M>, { _tag: L }> extends infer S
                          ? { readonly _tag: `${K}.done.${L}` } & {
                              [P in keyof S as Exclude<P, "_tag">]: S[P]
                            }
                          : never
                      }[keyof D & string]
                    : KBox extends readonly [infer KeyType]
                      ? {
                          [L in keyof D & string]: {
                            readonly _tag: `${K}.done.${L}`
                            readonly value: {
                              readonly id: KeyType
                              readonly value: Extract<StateOf<M>, { _tag: L }>
                            }
                          }
                        }[keyof D & string]
                      : never
                  : Row[K] extends Join<infer P, infer _D>
                    ? { readonly _tag: `${K}.done` } & Results<P>
                    : never
        : never
    }[keyof Row & string]
type RowReplyTags<Row> = [HasDecl<Row>] extends [never]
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
                    : never
        : never
    }[keyof Row & string]
export type ReplyTags<T> = [Extract<CellValues<T>, Declaration>] extends [never]
  ? never
  : { [F in keyof T]: RowReplyTags<T[F]> }[keyof T]
export type Replies<T> = [Extract<CellValues<T>, Declaration>] extends [never]
  ? never
  : { [F in keyof T]: RowReplies<T[F]> }[keyof T]
export type Manual<E, T> = Exclude<E, { readonly _tag: ReplyTags<T> }>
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
type ChildReplies<R, C extends { event: Tagged; target: unknown } = Completions<R>> = [C] extends [
  never,
]
  ? unknown
  : { [E in C as E["event"]["_tag"]]: E["target"] }
type WhenReplies<R, N extends string = Keys<R, "when">> = [N] extends [never]
  ? unknown
  : { [K in N as `${K}.when`]?: R[K & keyof R] extends Rule<infer C> ? C : never }
export type RowOf<R> =
  HasDecl<R> extends infer D extends Declaration
    ? [D] extends [never]
      ? R
      : PublicRow<R> &
          ([Extract<D["kind"], "child" | "join">] extends [never] ? unknown : ChildReplies<R>) &
          ("task" extends D["kind"] ? TaskReplies<R> : unknown) &
          ("watch" extends D["kind"] ? WatchReplies<R> : unknown) &
          ("timer" extends D["kind"] ? TimerReplies<R> : unknown) &
          ("when" extends D["kind"] ? WhenReplies<R> : unknown)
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
type CellDecisions<C, IncludeWhen extends boolean> = C extends string
  ? never
  : Mapped<Branches<C, IncludeWhen>>
export type AllDecisions<T, IncludeWhen extends boolean> = CellDecisions<CellValues<T>, IncludeWhen>
// A rejected rule tries the next rule. Only dispatched edges can refuse the input.
export type Refusals<T> = Reasons<AllDecisions<T, false>>
export type Selected<Row, N, Kind extends "task" | "watch", V, Fallback> = N extends keyof Row
  ? Row[N] extends { kind: Kind; spec: { match: infer M } }
    ? M[Label<V> & keyof M]
    : Fallback
  : Fallback
export type Select<Row, Event, Fallback> = Event extends {
  readonly _tag: `${infer N}.done`
  readonly value: infer V
}
  ? Selected<Row, N, "task", V, Fallback>
  : Event extends {
        readonly _tag: `${infer N}.each`
        readonly value: infer V
      }
    ? Selected<Row, N, "watch", V, Fallback>
    : Fallback

type Job = Owner & {
  readonly [runtime]: typeof manage
  readonly [bind]: (options: Bindings) => Runner
  readonly name: string
  readonly key: ((state: Tagged) => unknown) | undefined
  readonly when?: ((state: Tagged) => boolean) | undefined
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
  readonly keys: ((state: Tagged) => Iterable<Key>) | undefined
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
  readonly keeps: (tag: string) => boolean
  readonly from: ReadonlySet<string>
  readonly when?: ((state: Tagged) => boolean) | undefined
  readonly keys?: ((state: Tagged) => Iterable<Key>) | undefined
  readonly kind: "child"
  readonly replies: readonly string[]
  readonly finish: (results: Record<string, Node>, key?: Key) => Tagged
  readonly name: string
  readonly [runtime]?: never
}
export type Plan = TaskPlan | WatchPlan | TimerPlan | ChildPlan

export type Outcome = Choice<Tagged, unknown>
export type Row = Record<
  string,
  (Outcome & { [expand]?: never }) | { [expand]: (context: Context) => void }
> & {
  readonly [shape]?: Shape
}
type SuccessCases = { done: Outcome; match?: never } | { done?: never; match: Record<string, Outcome> }
type Entry = { event: string; owner?: object; data?: "child" | "result" } & (
  | { choice: Outcome; field?: "value" | "error" | null; match?: never }
  | { field: "value"; match: Record<string, Outcome>; choice?: never }
)
export type Context = {
  flow: Flow
  events: Set<string>
  route: (
    event: string,
    branches: readonly Target[],
  ) => (state: Tagged, event: Tagged) => import("./graph.js").Result
  scope?: ReadonlySet<string> | undefined
  state: string
  name: string
  timers: TimerPlan[]
  jobs: (TaskPlan | WatchPlan | ChildPlan)[]
  replies: Map<string, object>
  states: Map<string, Row>
  resolve?: (name: string) => string
  source?: (state: Tagged) => Tagged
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
  const { replies, scope, states, resolve, source: leaf, state, add } = context
  const { event, field, choice, match } = entry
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
          const fields = states.get(to ?? state)?.[shape]
          return {
            to,
            map(position, input) {
              const event = input as Tagged & { value?: unknown; error?: unknown }
              const arg = field === null ? undefined : field ? event[field] : event
              if (label !== undefined && ((arg as Tagged | null)?._tag ?? arg) !== label) return skip
              const source = leaf?.(position) ?? position
              if (reduce) return reduce(source, arg)
              if (!fields) return {}
              // Child exits carry fields for both row kinds. A bare schema on other
              // activities parses the latest source, even when a task has a result.
              if (fields.parse && entry.data !== "child") return fields.project(source)
              return entry.data ? fields.project(arg) : {}
            },
          }
        },
      ),
    ),
  )
}

// Missing optional fields select undefined, never a property on the prototype.
export function select(state: Tagged, input: string): unknown {
  return Object.hasOwn(state, input) ? (state as Record<string, unknown>)[input] : undefined
}

type Declare<V, P = never> = <S, const R extends Operation<S, V, P>>(spec: R) => Request<S, V, R, P>
/** A direct done destination can infer the result from its trusted fields. */
export function task<V, P = never>(): Declare<V, P>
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

// A task name becomes an own property of the promise returned to the caller.
const promiseMethods = ["then", "catch", "finally"] as const
export type PromiseMethod = (typeof promiseMethods)[number]

export function request(spec: object, options: { bind: TaskPlan[typeof bind]; release?: true }) {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const job = spec as {
    when?: (state: Tagged) => boolean
    key?: (state: Tagged) => unknown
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
      install(context, name)
      if (promiseMethods.includes(name as PromiseMethod))
        invalid(production ? "FSM7" : `Task "${name}" conflicts with a Promise method`)
      const {
        input,
        when,
        key = input === undefined ? undefined : (source: Tagged) => select(source, input),
      } = job
      const done = name + ".done",
        fail = name + ".fail",
        each = job.each !== undefined ? name + ".each" : undefined
      reply(context, {
        event: done,
        field: "value",
        ...(typeof job.done === "string" && { data: "result" as const }),
        ...(job.match ? { match: job.match } : { choice: job.done }),
      })
      reply(context, { event: fail, choice: job.fail, field: "error" })
      if (each) reply(context, { event: each, choice: job.each!, field: "value" })
      if (scope?.size) return
      jobs.push(
        Object.freeze({
          ...(scope ? { keep: (tag: string) => scope.has(tag) } : { state }),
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
        readonly when?: (state: S) => boolean
        readonly key?: (state: S) => unknown
        readonly next: C
      },
): Timer<C, S>
export function after(
  ms: number,
  options:
    | Choice<Tagged, unknown>
    | {
        when?: (state: Tagged) => boolean
        key?: (state: Tagged) => unknown
        next: Choice<Tagged, unknown>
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
      schedule(ms, { signal, clock: parent.clock, fire: () => send({ _tag: event }) })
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
      reply(context, { event, choice: next, field: null })
      if (scope?.size) return
      timers.push(
        Object.freeze({
          ...(scope ? { keep: (tag: string) => scope.has(tag) } : { state }),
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

export function selectKeys(read: (state: Tagged) => Iterable<Key>, state: Tagged): Set<Key> {
  const ids = new Set<Key>()
  for (const id of read(state)) {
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
    run(source, { signal, send, parent }) {
      const data = input === undefined ? source : select(source, input)
      const resolve = (value: unknown) => send({ _tag: done, ...(value !== undefined && { value }) })
      const reject = (error: unknown) => send({ _tag: fail, error } as Tagged)
      const push = each
        ? (value?: unknown) =>
            send({ _tag: each, ...(value !== undefined && { value }) }, { stream: true })
        : undefined
      if (control) return control.task({ name, input: data, signal, push, resolve, reject })
      const scope = push ? { signal, push } : { signal }
      void invoke(
        () => (service as Task<unknown, unknown, unknown>)(data, scope as never),
        resolve,
        reject,
      ).catch(parent.report)
    },
  }
}
