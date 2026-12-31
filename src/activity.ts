import type { Key } from "./actor.js"
import type { Timer } from "./after.js"
import type { Asked } from "./ask.js"
import type { Shape } from "./author.js"
import type { Flow } from "./automatic.js"
import type { Call } from "./call.js"
import type { Child } from "./child.js"
import type { Exit, Completions, Results } from "./children.js"
import type { Capture } from "./direct.js"
import type { shape, ChoiceOk, One, Quiet, Reasons } from "./edge.js"
import { type expand, choices, type Target } from "./graph.js"
import type { History } from "./history.js"
import type { Join } from "./join.js"
import type { Need } from "./lending.js"
import type { manage } from "./lifetime.js"
import {
  type bind,
  type runtime,
  rawBrowser,
  invalid,
  plain,
  type All,
  type Case,
  type Discriminant,
  type Event,
  type EventAt,
  type Surely,
  type Named,
  type Say,
  type Snapshot,
  type Variant,
} from "./model.js"
import type { Node } from "./nodes.js"
import type { State } from "./on.js"
import type { Parallel, RegionReplies } from "./parallel.js"
import type { implementation } from "./service.js"
import type { Supply } from "./slot.js"
import type { Start } from "./start.js"
import type { KeyedWatchKeys } from "./stream.js"
import type { Request } from "./task.js"
import type { Direct, Route } from "./to.js"
import type { Stream } from "./watch.js"
import type { Rule } from "./when.js"
import type { Launcher, Host, Scheduler } from "./work.js"

declare const process: { env: { NODE_ENV?: string } }

export type Lifetime = "cancel" | "finish"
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
/**
 * A spec that is checked against D and keeps its own type R. If D were the constraint of R, a typo in
 * `input` would replace R by D, and the table around it could no longer tell where the work leads.
 */
export type Spec<D, R> = Capture<NoInfer<D>, R>

declare const service: unique symbol
export type Provider<Spec> = { readonly [service]: Spec }
export type Bound = { readonly kind: "task"; readonly spec: Provider<{ bound: true }> }
export type ProviderOf<J> = J extends { spec: Provider<infer P> } ? P : {}
export type Failure<J> = J extends Provider<{ failure: infer E }> ? E : unknown
export type Declaration = {
  readonly kind: "task" | "call" | "timer" | "watch" | "child" | "join" | "when" | "parallel"
}
export type Scheduled<S> =
  | Request<S, unknown, unknown, unknown>
  | Stream<S, unknown>
  // Name neither the input nor the result, or the table would supply them before the function does.
  | { readonly kind: "call"; readonly source?: (state: S) => void }
  | Timer<unknown, S>
  | Rule<unknown, S>
// Check the source strictly, while letting the caller annotate the payload.
// The method signature gives an unannotated payload the safe default unknown.
export type Handler<S> =
  | string
  | Direct<string | null>
  | ({ readonly to: string | null; readonly map: (data: S, payload: never) => unknown } & {
      map(data: S, payload: unknown): unknown
    })
export interface Local<S> {
  [name: string]:
    | Handler<S>
    | readonly Handler<S>[]
    | Scheduled<S>
    | { readonly kind: "child"; readonly source?: (state: S) => void }
    | Join
    | History
    | { readonly kind: "parallel" }
}
type TableRow<S extends Snapshot, E extends Event, From> = {
  readonly [T in E["type"]]?: Choice<From, Named<E, T>["data"]> | S["state"] | Scheduled<From>
} & Local<From>
export type Table<S extends Snapshot, E extends Event> = {
  readonly [F in S["state"]]:
    | TableRow<S, E, Variant<S, F>["data"]>
    | State<Variant<S, F>["data"], unknown>
}

type Success<T> = T extends { match: infer M }
  ? M[keyof M]
  : T extends { done: infer D }
    ? D
    : never
type WatchSuccess<T> = T extends { match: infer M }
  ? M[keyof M]
  : T extends { each: infer D }
    ? D
    : never
/** Only work that borrows says which one, and what its loss means. */
type LoanKeys<J> = J extends Provider<{ needs: unknown }> ? "at" | "onLoss" : never
type CallKeys<J> =
  | (J extends Provider<{ needs: unknown }> ? "when" | "input" | "at" | "unavailable" : never)
  | "key"
  | "done"
  | "fail"
  | typeof service
export type OperationKeys<J> =
  | LoanKeys<J>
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
  | Exclude<LoanKeys<J>, "onLoss">
  | KeyedWatchKeys
  | typeof service
  | (J extends Provider<{ key: never }> ? "key" | "input" | "by" | "match" : never)
/** The labels of `match` that no result has. */
type ExtraLabel<J, V> = J extends { match: infer M } ? Exclude<keyof M, Label<V, By<J>>> : never
type MatchOk<Map, F extends string, From, J, V, O, R, M> = [ExtraLabel<J, V>] extends [never]
  ? All<
      {
        [K in keyof M]: ChoiceOk<
          Map,
          F,
          From,
          Matched<V, K, By<J>>,
          O,
          R,
          M[K],
          J extends { by: string } ? "value" : "signal"
        >
      }[keyof M]
    >
  : false
/**
 * TypeScript can lose the spec of a call that it rejects, and reports why there. The table accepts the
 * rest and takes every state as a possible destination, so that the mistake is reported once.
 */
type Lost<J> = [keyof J & string] extends [never] ? true : false
type OperationOk<Map, F extends string, From, J, V, P, O, R> = J extends { fail: infer X }
  ? [Exclude<keyof J, OperationKeys<J>>] extends [never]
    ? ChoiceOk<Map, F, From, Failure<J>, O, R, X, "signal"> extends true
      ? (
          J extends { each: infer Ep }
            ? ChoiceOk<Map, F, From, P, O, R, Ep>
            : [P] extends [never]
              ? true
              : false
        ) extends true
        ? J extends { match: infer M }
          ? MatchOk<Map, F, From, J, V, O, R, M>
          : ChoiceOk<Map, F, From, V, O, R, Success<J>>
        : false
      : false
    : false
  : Lost<J>
type WatchOk<Map, F extends string, From, J, V, O, R> = [Exclude<keyof J, WatchKeys<J>>] extends [
  never,
]
  ? (
      J extends { fail: infer X } ? ChoiceOk<Map, F, From, Failure<J>, O, R, X, "signal"> : true
    ) extends true
    ? J extends { match: infer M }
      ? MatchOk<Map, F, From, J, V, O, R, M>
      : J extends { each: infer D }
        ? ChoiceOk<Map, F, From, V, O, R, D>
        : true
    : false
  : false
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
export type ActivityOk<Map, F extends string, From, C, O, R> =
  C extends Request<From, infer V, infer J, infer P>
    ? Misnames<F, From, J> extends true
      ? false
      : OperationOk<Map, F, From, J, V, P, O, R>
    : C extends Stream<From, infer V, infer J>
      ? Misnames<F, From, J> extends true
        ? false
        : WatchOk<Map, F, From, J, V, O, R>
      : C extends Call<From, never, infer V, infer J>
        ? All<
            | ([Exclude<keyof J, CallKeys<J>>] extends [never] ? true : false)
            | (J extends { done: infer D } ? ChoiceOk<Map, F, From, V, O, R, D> : true)
            | (J extends { fail: infer X }
                ? ChoiceOk<Map, F, From, Failure<J>, O, R, X, "signal">
                : true)
          >
        : C extends Timer<infer D, From> | Rule<infer D, From>
          ? ChoiceOk<Map, F, From, void, O, R, D>
          : false
/** What is wrong with the options of a task, a watch or a call, apart from where they lead. */
export type OptionFault<F extends string, From, At extends string, C> =
  C extends Request<infer _S, infer V, infer J, infer _P>
    ? SpecFault<F, From, At, J, V, OperationKeys<J>>
    : C extends Stream<infer _S, infer V, infer J>
      ? SpecFault<F, From, At, J, V, WatchKeys<J>>
      : C extends Call<infer _S, never, infer V, infer J>
        ? SpecFault<F, From, At, J, V, CallKeys<J>>
        : never
type SpecFault<F extends string, From, At extends string, J, V, Known> =
  | Say<`Unknown option '${Exclude<keyof J, Known> & string}' at ${At}`>
  | Say<`Unknown outcome '${ExtraLabel<J, V> & string}' in match at ${At}`>
  | (Misnames<F, From, J> extends true
      ? Say<`input at ${At} names a field, and '${F}' stores no fields. Leave it out to pass the data itself`>
      : never)

type Cells<R> = R extends unknown ? R[keyof R & string] : never
export type CellValues<T> = Cells<T[keyof T]>
type HasDecl<Row> = Row extends unknown ? Extract<Row[keyof Row & string], Declaration> : never

export type KindOf<Row> = Row extends unknown
  ? Row[keyof Row & string] extends infer C
    ? C extends Declaration
      ? C["kind"]
      : never
    : never
  : never
export type Kinds<T> = KindOf<T[keyof T]>
export type ServiceKinds<T> = Exclude<Kinds<T>, "timer" | "when" | "call">

export type Keys<Row, Kind extends string> = {
  [K in keyof Row & string]: Row[K] extends { readonly kind: Kind } ? K : never
}[keyof Row & string]
export type RowEventKeys<Row> = {
  [K in keyof Row & string]: Row[K] extends Declaration ? never : K
}[keyof Row & string]
export type Names<T, Kind extends string = "task"> = { [F in keyof T]: Keys<T[F], Kind> }[keyof T]
export type Source<T, N, Kind extends string = "task"> = {
  [F in keyof T & string]: N extends keyof T[F]
    ? T[F][N] extends { readonly kind: Kind }
      ? F
      : never
    : never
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
                ? | (J extends { each: unknown } | { match: unknown }
                      ? EventAt<`${K}.each`, V>
                      : never)
                  | (J extends { fail: unknown } ? EventAt<`${K}.fail`, Failure<J>> : never)
                : Row[K] extends Call<infer _S, never, infer V, infer J>
                  ? | (J extends { done: unknown } ? EventAt<`${K}.done`, V> : never)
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
              ? | `${K}.done`
                | `${K}.fail`
                | (J extends { readonly each: unknown } ? `${K}.each` : never)
              : Row[K] extends { readonly kind: "watch"; readonly spec: infer J }
                ? | (J extends { readonly each: unknown } | { readonly match: unknown }
                      ? `${K}.each`
                      : never)
                  | (J extends { readonly fail: unknown } ? `${K}.fail` : never)
                : Row[K] extends { readonly kind: "call"; readonly spec: infer J }
                  ? | (J extends { readonly done: unknown } ? `${K}.done` : never)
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
type CallReplies<R, N extends string = Keys<R, "call">> = {
  [K in N as R[K & keyof R] extends { spec: { done: unknown } } ? `${K}.done` : never]: R[K &
    keyof R] extends { spec: { done: infer D } }
    ? D
    : never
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
          ("call" extends D["kind"] ? CallReplies<R> : unknown) &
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
      | (Lost<J> extends true ? string : never)
    : C extends { readonly kind: "watch"; readonly spec: infer J }
      ? WatchSuccess<J> | (J extends { fail: infer X } ? X : never)
      : C extends { readonly kind: "call"; readonly spec: infer J }
        ? (J extends { done: infer D } ? D : never) | (J extends { fail: infer X } ? X : never)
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

/** What a selection knows apart from the data: the calls of its step, and the runs that can go on. */
export type Asking = {
  readonly starts: readonly Start[] | undefined
  readonly prior: ReadonlyMap<unknown, unknown> | undefined
}
/** Where work runs, and how often. A group keeps it for as long as the machine stays inside. */
export type Home = {
  readonly from: ReadonlySet<string>
  /** All of these states share it. Otherwise it belongs to one visit of one state. */
  readonly group: boolean
  /** One run for each of these. Without it a single run has the key of the plan. */
  readonly items?: ((data: unknown, at: Asking) => readonly unknown[]) | undefined
  /** An event from a caller starts it again. */
  readonly debounce?: true
}
type Job = Home & {
  readonly [runtime]: typeof manage
  readonly [bind]: (host: Host, scheduler: Scheduler) => Launcher
  readonly name: string
  readonly key: ((data: unknown) => unknown) | undefined
  readonly when?: ((data: unknown) => boolean) | undefined
  readonly keys?: ((data: unknown) => Iterable<Key>) | undefined
  /** What it borrows from the owner of the actor. */
  readonly needs?: Need | undefined
  /** What the last subscriber leaving does. A run without it also survives its own reply. */
  readonly onUnsubscribe?: Lifetime | undefined
}
export type TaskPlan = Job & {
  readonly [implementation]?: unknown
  readonly kind: "task"
  readonly release?: string
  readonly input: string | undefined
  readonly done: string
  readonly fail: string
  readonly each?: string | undefined
  readonly asked?: never
}
/** A step starts it, and not the state. It can leave out either reply. */
export type CallPlan = Job & {
  readonly [implementation]: unknown
  readonly kind: "task"
  readonly asked: Asked
  readonly done: string | undefined
  readonly fail: string | undefined
  readonly release?: never
  readonly input?: never
  readonly each?: never
}
export type WatchPlan = Job & {
  readonly kind: "watch"
  readonly input: string | undefined
  readonly each: string | undefined
  readonly fail: string | undefined
  readonly asked?: never
}
export type TimerPlan = Job & {
  readonly kind: "timer"
  readonly ms?: number
  readonly event: string
  readonly asked?: never
}
export type ChildModel = { readonly plans: readonly Plan[]; readonly states: readonly string[] }
export type ChildPlan = Home & {
  readonly members: readonly {
    readonly name: string
    readonly model: ChildModel
    readonly done: Readonly<Record<string, readonly { to: string | null; mapped: boolean }[]>>
  }[]
  readonly when?: ((data: unknown) => boolean) | undefined
  readonly keys?: ((data: unknown) => Iterable<Key>) | undefined
  readonly key?: never
  readonly asked?: never
  readonly kind: "child"
  readonly replies: readonly string[]
  readonly finish: (results: Record<string, Node>, key?: Key) => Event
  readonly name: string
  readonly [runtime]?: never
}
/** The regions of a state. Each one runs the plans of its own machine. */
export type ParallelPlan = {
  readonly kind: "parallel"
  readonly from: ReadonlySet<string>
  readonly members: readonly { readonly name: string; readonly model: ChildModel }[]
  readonly [runtime]?: never
}
export type Plan = TaskPlan | CallPlan | WatchPlan | TimerPlan | ChildPlan | ParallelPlan

export type Outcome = Choice<unknown, unknown>
export type Row = Record<
  string,
  (Outcome & { [expand]?: never }) | { [expand]: (context: Context) => void }
> & {
  readonly [shape]?: Shape
}
export type SuccessCases =
  | { done: Outcome; by?: never; match?: never }
  | { done?: never; by?: string; match: Record<string, Outcome> }
type Entry = {
  carries?: boolean | undefined
  event: string
  owner?: object
} & (
  | { choice: Outcome; by?: never; match?: never }
  | { by?: string | undefined; match: Record<string, Outcome>; choice?: never }
)
export type Context = {
  flow: Flow
  events: Set<string>
  add: (
    event: string,
    branches: readonly Target[],
  ) => void | ((state: Snapshot, payload?: unknown) => import("./graph.js").Result)
  scope?: ReadonlySet<string> | undefined
  state: string
  name: string
  timers: TimerPlan[]
  jobs: (TaskPlan | CallPlan | WatchPlan | ChildPlan | ParallelPlan)[]
  replies: Map<string, object>
  resolve?: (name: string) => string
}

export function home({ scope, state }: Pick<Context, "scope" | "state">): Home {
  return {
    from: scope ?? new Set([state]),
    group: !!scope,
  }
}

// A declaration owns its reply names. Lower them to ordinary routes here so
// pure machines never load service result matching or ownership checks.
export function reply(context: Context, entry: Entry) {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const { replies, scope, resolve, state, add } = context
  const { event, by, choice, match } = entry
  if (!production) {
    const owner = entry.owner ?? scope ?? entry
    const prev = replies.get(event)
    if (prev && prev !== owner) invalid(`Duplicate activity "${event}"`)
    replies.set(event, owner)
  } else replies.set(event, entry)
  const at = production ? "" : state + "." + event
  function targets(outcome: Outcome) {
    const list = choices(outcome, at)
    // A bare failure or match label selects a state. A mapper or data declaration can keep it.
    const carries = match && by === undefined ? false : entry.carries
    for (const target of list) {
      target.carries = carries
      if (resolve && target.to !== null) target.to = resolve(target.to)
    }
    return list
  }
  if (!match) return add(event, targets(choice))
  // Keep the full set of possible targets for graph inspection. Read the
  // discriminant exactly once, even for an arm with several guarded routes.
  const arms = new Map<unknown, Target[]>()
  const all = Object.entries(match).flatMap(([label, outcome]) => {
    const arm = targets(outcome)
    arms.set(label, arm)
    return arm
  })
  if (!production && !all.length) invalid(`No targets at ${at}`)
  return add(
    event,
    Object.assign(all, {
      pick(value: unknown) {
        return arms.get(by === undefined ? value : (value as Record<string, unknown>)[by]) ?? []
      },
    }),
  )
}

// A missing field of a plain record selects undefined, never a property on Object.prototype.
// A class instance or a Map keeps its getters on its own prototype.
export function select(data: unknown, input: string): unknown {
  return plain(data) && !Object.hasOwn(data, input)
    ? undefined
    : (data as Record<string, unknown>)[input]
}

export type Services = {
  readonly initial?: unknown
  readonly resources?: Readonly<Record<string, Supply<unknown, unknown> | undefined>> | undefined
  readonly tasks?: object | undefined
  readonly watch?: object | undefined
  readonly onOutput?: unknown
  readonly onError?: unknown
  readonly children?: Readonly<Record<string, Services | undefined>> | undefined
}
