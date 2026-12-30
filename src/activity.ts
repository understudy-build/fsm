import type { Key } from "./actor.js"
import type { Shape, State, DataType } from "./author.js"
import type { Rule, Flow } from "./automatic.js"
import type { Call } from "./borrow.js"
import type { Child, Exit, Join, Completions, Parallel, RegionReplies, Results } from "./child.js"
import type { Capture } from "./direct.js"
import type {
  shape,
  Direct,
  ChoiceOk,
  Keys as UnionKeys,
  Late,
  One,
  Route,
  Quiet,
  Reasons,
} from "./edge.js"
import { expand, choices, type Target } from "./graph.js"
import { idOf } from "./id.js"
import type { call, lend } from "./lending.js"
import { manage, type Run } from "./lifetime.js"
import { select, take } from "./loan.js"
import {
  bind,
  runtime,
  rawBrowser,
  invalid,
  message,
  type All,
  type Case,
  type Discriminant,
  type Event,
  type EventAt,
  type Fits,
  type IsAny,
  type Surely,
  type Named,
  type Problem,
  type Say,
  type Snapshot,
  type Variant,
} from "./model.js"
import type { History } from "./scope.js"
import { install } from "./send.js"
import type { Supply } from "./slot.js"
import type { Node } from "./tree.js"
import type { Stream, KeyedWatchKeys } from "./watch.js"
import { catchUp, now, schedule, type Launcher, type Host, type Task } from "./work.js"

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
type Options<S> = {
  readonly when?: (data: S) => boolean
  readonly key?: (data: S) => unknown
  readonly fail: Choice<S, unknown>
  readonly onUnsubscribe?: Lifetime
}
type MissingProgress =
  "For 'each', use f.task({ result: f.data<Result>, progress: f.data<Progress> }, { ... })"
type NoProgress<R> = [R] extends [{ each: {} }]
  ? Problem<MissingProgress>
  : { readonly each?: never }
type Operation<S, V, R, M = never, B = never, Progress = NoProgress<R>> = Options<S> & {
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

export interface Request<in S, out V, out R = unknown, out P = never> {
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
type OperationKeys<J> =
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

/** Where work runs, and how often. A group keeps it for as long as the machine stays inside. */
export type Home = {
  readonly from: ReadonlySet<string>
  /** All of these states share it. Otherwise it belongs to one visit of one state. */
  readonly group: boolean
  /** One run for each of these. Without it a single run has the key of the plan. */
  readonly items?: ((data: unknown) => readonly unknown[]) | undefined
  /** An event from a caller starts it again. */
  readonly debounce?: true
}
/** What a job borrows, and which one when several share the name. */
export type Need = {
  readonly name: string
  readonly at?: ((input: unknown) => unknown) | undefined
  /** What losing it does to a job in flight. A watch always starts again. */
  readonly onLoss: "fail" | "restart"
  /** Whether a call that finds nothing is dropped without a failure. */
  readonly unavailable?: "ignore" | undefined
  readonly lend: typeof lend
}
type Job = Home & {
  readonly [runtime]: typeof manage
  readonly [bind]: (host: Host) => Launcher
  readonly name: string
  readonly key: ((data: unknown) => unknown) | undefined
  readonly when?: ((data: unknown) => boolean) | undefined
  readonly keys?: ((data: unknown) => Iterable<Key>) | undefined
  /** What it borrows from the owner of the actor. Without it nothing holds back a start. */
  readonly needs?: Need | undefined
  /** A step starts it. Without this the state does, for as long as the state lasts. */
  readonly asked?: typeof call | undefined
  /** What the last subscriber leaving does. A run without it also survives its own reply. */
  readonly onUnsubscribe?: Lifetime | undefined
}
export const implementation = Symbol()
export type TaskPlan = Job & {
  readonly [implementation]?: unknown
  readonly kind: "task"
  readonly release?: string
  readonly input: string | undefined
  /** A call can leave out either reply. */
  readonly done: string | undefined
  readonly fail: string | undefined
  readonly each?: string | undefined
}
/** A state keeps these running, so they always reply. */
export type Replying = { readonly done: string; readonly fail: string }
export type WatchPlan = Job & {
  readonly [implementation]?: unknown
  readonly kind: "watch"
  readonly input: string | undefined
  readonly each: string | undefined
  readonly fail: string | undefined
}
export type TimerPlan = Job & {
  readonly kind: "timer"
  readonly ms?: number
  readonly event: string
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
  jobs: (TaskPlan | WatchPlan | ChildPlan | ParallelPlan)[]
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

// Keep literals on valid specs. An invalid input or key must not intersect
// its expected type to never and make every valid sibling fail with it.
type Settings<S, R> = Capture<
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

// An untyped parameter must not erase the other services' requirements.
// Use the input key as the inference site. The spec itself depends on this
// parameter when TypeScript checks an inline key or when callback.
type Parameter<K, I> = IsAny<K, I> extends true ? unknown : I
type SelectedInput<K extends string, I> = Record<K, Parameter<K, I>>
// A widened string guarantees no field.
type Selection<K extends string, I, R> = Settings<NoInfer<SelectedInput<K, I>>, R> & {
  readonly input: {} extends Record<K, 1> ? never : K
}
type ServiceInput<S, I, K extends keyof S> = unknown extends S
  ? I
  : NoInfer<[K] extends [never] ? S : S[K]>

// TypeScript checks a nested to() while a plain row's data is still never. Only a service that takes the whole state can
// supply that type. Check for input before inferring its key from the spec.
type Whole<S, K, I> = [S] extends [never]
  ? Parameter<K, I>
  : unknown extends S
    ? Parameter<K, I>
    : S

// A list of branches also has a map method. Give a single route its own context so
// TypeScript can infer the service result before checking the mapper's parameters.
type Mapped<S, V, D> = Options<S> & {
  readonly done: Route<S, V, string | null, D>
  readonly each?: never
  readonly by?: never
  readonly match?: never
}

// On an invalid call TypeScript keeps the partial spec. Leave a missing
// failure route unreachable so only run() reports it, not the whole machine.
type RunSpec<R> = (unknown extends R
  ? unknown
  : R extends { fail: unknown }
    ? R
    : R & { readonly fail: never }) &
  Provider<{ bound: true }>

// Keep S visible in the return type so on(data<T>, ...) can supply it before
// TypeScript checks an inline service. Otherwise I comes from the function.
/** Bind an async service. A mapper in `done` or `match` knows its result, even of an inline service. */
export function run<S, I, V, const D, const R, const K extends keyof S & string = never>(
  run: Task<ServiceInput<S, I, K>, V>,
  spec: Settings<S, R> &
    (
      | (Mapped<NoInfer<Whole<S, K, I>>, V, D> & { readonly input?: never })
      | (Mapped<NoInfer<S>, V, D> & { readonly input: string })
    ) &
    (R extends { input: unknown } ? { readonly input: K & keyof S } : unknown),
): Request<S & (unknown extends S ? Parameter<K, I> : unknown), V, RunSpec<R>>
/** Use the state as the service input. Without a declaration, its parameter supplies the state type. */
export function run<
  S,
  I,
  V,
  const R,
  const M,
  const B extends string = never,
  const K extends keyof S & string = never,
>(
  run: Task<ServiceInput<S, I, K>, V>,
  spec: Settings<S, R> &
    Operation<NoInfer<Whole<S, K, I>>, V, R, M, B> & {
      readonly input?: K
    },
): Request<S & (unknown extends S ? Parameter<K, I> : unknown), V, RunSpec<R>>
/** With a named input, the mapper still receives the whole state. */
export function run<I, V, const K extends string, const D, const R>(
  run: Task<I, V>,
  spec: Selection<K, I, R> & Mapped<NoInfer<SelectedInput<K, I>>, V, D>,
): Request<SelectedInput<K, I>, V, RunSpec<R>>
/** A named input requires that field on the state. */
export function run<I, V, const K extends string, const R, const M, const B extends string = never>(
  run: Task<I, V>,
  // TypeScript reports the last overload on failure. Check fail before input
  // and keep a whole-state mapper valid when no key was supplied.
  spec: Operation<NoInfer<string extends K ? Parameter<K, I> : SelectedInput<K, I>>, V, R, M, B> &
    Selection<K, I, R>,
): Request<SelectedInput<K, I>, V, RunSpec<R>>
export function run(source: unknown, spec: unknown): unknown {
  if (typeof source !== "function") invalid("A task implementation must be a function")
  return request(spec, { bind: bindTask, service: { [implementation]: source } })
}

/** The key of a job whose declaration has none. Another input or another loan is other work. */
export function keyOf(
  { key, input }: { key?: TaskPlan["key"]; input?: string | undefined },
  at?: Need["at"],
) {
  if (key) return key
  if (input !== undefined) return (data: unknown) => select(data, input)
  return at
}

export function request(
  spec: unknown,
  options: {
    needs?: Need
    bind: TaskPlan[typeof bind]
    release?: true
    service?: Pick<TaskPlan, typeof implementation>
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
      const { input, when } = job
      const { needs } = options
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
          ...(needs && { needs }),
          input,
          when,
          key: keyOf(job, needs?.at),
          done,
          fail,
          each,
          // A pause releases a receipt. A write that cannot be retried must finish.
          onUnsubscribe: options.release
            ? undefined
            : needs?.onLoss === "fail"
              ? "finish"
              : (job.onUnsubscribe ?? "cancel"),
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
export function after<T>(...late: Late): () => T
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
function bindTimer(this: TimerPlan, { opts }: Host): Launcher {
  const { event, ms } = this
  return (_, { run, signal, send }) => {
    const clock = opts?.clock
    const at = now(clock)
    const fire = () => send(message(event))
    // Part of the delay can be over. A clock that moved back never adds any.
    const due = (run.due = Math.min(run.due ?? Infinity, at + ms!))
    if (due <= at) catchUp({ due, signal, fire }, clock)
    else schedule(due - at, { signal, clock, fire })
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
      const { name, timers, scope } = context
      const event = name + ".after"
      reply(context, { event, choice: next })
      if (scope?.size) return
      timers.push(
        Object.freeze({
          ...home(context),
          name,
          kind: "timer",
          [runtime]: manage,
          onUnsubscribe: "cancel" as const,
          ...spec,
          event,
        }),
      )
    },
  }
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
/** Read a task from the options, or the one that its declaration carries. */
export function takeTask(
  { opts }: Pick<Host, "opts">,
  plan: Pick<TaskPlan, "name" | typeof implementation>,
) {
  const { name } = plan
  const tasks = opts?.tasks as Record<string, unknown> | undefined
  const override = tasks && Object.hasOwn(tasks, name) ? tasks[name] : undefined
  const service = override === undefined ? plan[implementation] : override
  if (typeof service !== "function") invalid(`Missing task for "${name}"`)
  return service
}

export function takeWatch(
  { opts }: Pick<Host, "opts">,
  { name, [implementation]: own }: Pick<WatchPlan, "name" | typeof implementation>,
) {
  if (own) return own as (input: unknown, channel: object) => unknown
  const watches = opts?.watch as Record<string, unknown> | undefined
  const fn = watches && Object.hasOwn(watches, name) ? watches[name] : undefined
  if (typeof fn !== "function") invalid(`Missing watch for "${name}"`)
  return fn as (input: unknown, channel: object) => unknown
}

export async function invoke(
  call: () => unknown,
  reply: {
    readonly resolve: (value: unknown) => void
    readonly reject: (error: unknown) => void
    /** Settle at once when there is no promise, so nothing can interrupt what already happened. */
    readonly direct?: boolean
  },
) {
  let value: unknown
  try {
    value = call()
    if (!reply.direct || typeof (value as PromiseLike<unknown> | null)?.then === "function")
      value = await value
  } catch (error) {
    return reply.reject(error)
  }
  reply.resolve(value)
}

/** The run behind the scope of a service. It is not enumerable. */
export const activation = Symbol()
const define = Object.defineProperty
// Every scope shares one getter, which keeps the object small.
const runId = {
  configurable: true,
  enumerable: true,
  get(this: { readonly [activation]: Run }) {
    return idOf(this[activation])
  },
}
function bindTask(this: TaskPlan, host: Host): Launcher {
  const { control, report } = host
  const { name, asked, done, fail, each } = this
  const service = control ? undefined : takeTask(host, this)
  return (data, { signal, send, run, end }) => {
    const read = () => take(this, data)
    const resolve = (value: unknown) => (done ? send(message(done, value)) : end())
    function reject(cause: unknown) {
      if (fail) return send(message(fail, cause))
      if (signal.aborted) return
      end()
      report(cause)
    }
    const push = each ? (value?: unknown) => send(message(each, value), true) : undefined
    if (control) return control.task({ name, input: read(), signal, push, resolve, reject })
    const scope = define({ signal, ...(push && { push }) }, activation, {
      value: run,
    })
    define(scope, "runId", runId)
    // A getter can throw. The transition has already committed, so it fails like the service would.
    void invoke(() => (service as Task<unknown, unknown, unknown>)(read(), scope as never), {
      resolve,
      reject,
      direct: !!asked,
    }).catch(report)
  }
}

/** How a job with a function of its own runs. */
export const single: TaskPlan[typeof bind] = bindTask
