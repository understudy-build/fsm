import type { Schema } from "./schema.js"
import type { Rule } from "./automatic.js"
import type { Scope, Shared } from "./hierarchy.js"
import type {
  AllBranches,
  Branches,
  CellValues,
  Kinds,
  Refusals,
  Replies,
  RowReplies,
  ActivityOk,
  By,
  Failure,
  Local,
  Matched,
  OptionFault,
  Provider,
  Request,
  RowEventKeys,
  Timer,
  Declaration,
  Names,
  ChildModel,
} from "./activity.js"
import type { History } from "./scope.js"
import type { Stream } from "./watch.js"
import {
  shape,
  type skip,
  type BareData,
  type BranchOk,
  type ChoiceOk,
  type Direct as Unmapped,
  type Emission,
  type Target,
  type Outputs,
  type Reasons,
  type Route,
} from "./edge.js"
import type {
  Child,
  ChildNames,
  DeclarationOf,
  Exit,
  Join,
  Parallel,
  Results,
  RowChildNames,
  RowTreeNames,
} from "./child.js"
import type { Machine } from "./machine.js"
import {
  invalid,
  rawBrowser,
  type All,
  type Event,
  type EventAt,
  type Fits,
  type IsKnown,
  type IsNever,
  type IsUnknown,
  type IsVoid,
  type Named,
  type Problem,
  type Say,
  type Snapshot,
  type StateAt,
  type Variant,
} from "./model.js"

declare const process: { env: { NODE_ENV?: string } }

export type Shape = {
  schema?: Schema<unknown>
  parse?: (data: unknown, previous?: unknown) => unknown
  /** How to save data made of the snapshots of other machines, given how to save one of them. */
  regions?: (compile: (region: string, model: ChildModel) => Codable) => Codable
}
/** Checks and encodes a value that leaves for storage. */
export type Codable = {
  readonly schema: Schema<unknown>
  readonly encode: (data: any) => unknown
}
export type StateRow<S, I = never> = {
  readonly [shape]: { data: S; input: I }
}
// Keep this an intersection. TypeScript checks a call that returns a plain function type after its
// siblings, and `f.schema(validator)` in a table would then come too late to infer the table.
/** A state's data. Use it alone for a state without events or work, or call it with them. */
export type State<S, I = never> = StateRow<S, I> &
  (<const R extends Local<S>>(row: R) => R & StateRow<S, I>)

/** Declare the data a state stores: any type, kept as it is. */
export function state<S>(): State<S>
/** TypeScript infers a row only in a call of its own, so its type cannot follow an explicit S. */
export function state<S>(
  row: Problem<"Add an empty call before the row: state<Data>()({ ... })">,
): State<S>
export function state(events?: unknown): unknown {
  if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production" && events)
    invalid("Add an empty call before the row: state<Data>()({ ... })")
  return row({})
}

export function row(data: Shape): unknown {
  return Object.assign((row: object) => ({ ...row, [shape]: data }), { [shape]: data })
}

export type Definition = Record<string, object>
export type Data<R> = R extends StateRow<infer S, unknown> ? S : void
/** The input of a row with a schema, in a tuple so that an open input still counts as one. */
export type Incoming<R> =
  R extends StateRow<unknown, infer I> ? (IsNever<R, I> extends true ? never : [I]) : never
type InputOf<R> = R extends StateRow<infer S, infer I> ? (IsNever<R, I> extends true ? S : I) : never
type States<T> = { [K in keyof T & string]: StateAt<K, Data<T[K]>> }[keyof T & string]
type EventData<T, C, Row> = C extends string
  ? C extends keyof T
    ? InputOf<T[C]>
    : never
  : C extends Unmapped<infer K>
    ? K extends keyof T
      ? InputOf<T[K]>
      : InputOf<Row>
    : C extends Route<infer _S, infer E, infer _K, infer _D>
      ? IsUnknown<C, E> extends true
        ? never
        : E
      : C extends readonly (infer B)[]
        ? EventData<T, B, Row>
        : never
type Site<T, R, J> = R extends unknown ? (J extends keyof R ? EventData<T, R[J], R> : never) : never
type PublicKeys<R> = R extends unknown ? RowEventKeys<R> : never
type PublicMap<T, R = T[keyof T]> = {
  [K in PublicKeys<R>]: EventAt<K, Site<T, R, K>>
}
type Public<T, M = PublicMap<T>> = M[keyof M]

// A bare destination stores its payload as data, even one that looks like a decision. Emission says so.
type Edge<T, C, Private extends boolean = false> = C extends string
  ? C extends keyof T
    ? Private extends true
      ? [Incoming<T[C]>] extends [never]
        ? C
        : Route<Incoming<T[C]>[0], unknown, C, Emission<Incoming<T[C]>[0], never>>
      : T[C] extends StateRow<unknown, unknown>
        ? Route<unknown, InputOf<T[C]>, C, Emission<InputOf<T[C]>, never>>
        : C
    : C
  : C extends readonly unknown[]
    ? { [K in keyof C]: Edge<T, C[K], Private> }
    : C

// A single bare task success supplies trusted data. Schemas read the current source state.
type Direct<T, J> = J extends { done: infer K extends keyof T & string }
  ? T[K] extends StateRow<unknown, never>
    ? K
    : never
  : never
type Value<T, J, V> =
  IsNever<J, V> extends true ? ([Direct<T, J>] extends [never] ? void : Data<T[Direct<T, J>]>) : V
type Success<T, J, D, V> =
  D extends Direct<T, J> ? Route<unknown, V, D & string, Emission<V, never>> : Edge<T, D, true>
// Preserve the named provider in emitted declarations instead of copying its private symbol.
type Routes<T, J, V> = {
  [K in keyof J as K extends keyof Provider<unknown> ? never : K]: K extends "match"
    ? { [L in keyof J[K]]: Edge<T, J[K][L], true> }
    : K extends "done"
      ? Success<T, J, J[K], V>
      : K extends "fail" | "each"
        ? Edge<T, J[K], true>
        : J[K]
} & (J extends Provider<infer P> ? Provider<P> : {})
type Cell<T, C, HasSchema extends boolean, Row> = C extends { readonly to: string | null }
  ? C extends Unmapped<infer K>
    ? Direction<T, K, Row>
    : C
  : C extends Declaration
    ? C extends Request<infer S, infer V, infer J, infer P>
      ? HasSchema extends false
        ? [Direct<T, J>] extends [never]
          ? IsNever<J, V> extends true
            ? Request<S, void, J, P>
            : C
          : Request<S, Value<T, J, V>, Routes<T, J, Value<T, J, V>>, P>
        : Request<S, Value<T, J, V>, Routes<T, J, Value<T, J, V>>, P>
      : HasSchema extends false
        ? C
        : C extends Stream<infer S, infer V, infer J>
          ? Stream<S, V, Routes<T, J, V>>
          : C extends Rule<infer D, infer S>
            ? Rule<Edge<T, D, true>, S>
            : C extends Timer<infer D, infer S>
              ? Timer<Edge<T, D, true>, S>
              : C
    : Edge<T, C>
// A direct route stores its payload: the input of its destination, or of its own row for a stay.
// A schema decides what its row stores, so a stay there makes no emission, which marks stored data.
type Direction<T, K extends string | null, Row> = K extends keyof T
  ? Edge<T, K>
  : K extends null
    ? Row extends StateRow<unknown, unknown>
      ? Route<
          unknown,
          InputOf<Row>,
          null,
          [Incoming<Row>] extends [never] ? Emission<InputOf<Row>, never> : InputOf<Row>
        >
      : Route<unknown, unknown, null, void>
    : Unmapped<K>
type DataRows<T> = Extract<T[keyof T], StateRow<unknown, unknown>>
type NormalRow<T, R, HasSchema extends boolean> = [
  Extract<
    R[keyof R & string],
    | Unmapped<string | null>
    | (HasSchema extends false
        ? string | readonly unknown[] | { readonly kind: "task" }
        : string | readonly unknown[] | { readonly kind: "task" | "watch" | "when" | "timer" })
  >,
] extends [never]
  ? R
  : { [J in keyof R & string]: Cell<T, R[J], HasSchema, R> }
// A table without data keeps its own type, unless a cell of its own needs a rewrite.
type Normal<T> = [DataRows<T>] extends [never]
  ? [Extract<CellValues<T>, Unmapped<null> | { readonly kind: "task" }>] extends [never]
    ? T
    : { [F in keyof T]: NormalRow<T, T[F], false> }
  : [Incoming<T[keyof T]>] extends [never]
    ? { [F in keyof T]: NormalRow<T, T[F], false> }
    : { [F in keyof T]: NormalRow<T, T[F], true> }
export type Outcomes<T> = [Kinds<T>] extends [never]
  ? never
  : Normal<T> extends infer N
    ? { [F in keyof N]: RowReplies<N[F]> }[keyof N]
    : never
// Every mapper reads the stored output of its source and supplies the input of its destination.
type EntryData<R> = [Incoming<R>] extends [never] ? Data<R> : Incoming<R>[0]
type OtherOwner<T, F extends keyof T, K extends string, Kind extends string> = {
  [P in Exclude<keyof T, F>]: K extends keyof T[P]
    ? T[P][K] extends { readonly kind: Kind }
      ? P
      : never
    : never
}[Exclude<keyof T, F>]
type UniqueKind<Kind extends string> = Kind extends "task" | "watch" ? "task" | "watch" : Kind
type UniqueOk<T, F extends keyof T, K extends string, C extends Declaration> =
  C extends Rule<unknown>
    ? true
    : [OtherOwner<T, F, K, UniqueKind<C["kind"]>>] extends [never]
      ? true
      : Shared<T, F, K, UniqueKind<C["kind"]>>
type Releases = { readonly spec: Provider<{ readonly release: unknown }> }
// Automatic rules belong to a row. A running activity name identifies one owner.
type NameOk<T, F extends keyof T, K extends string, C extends Declaration> = C extends Releases
  ? `${K}.release` extends Names<T>
    ? false
    : UniqueOk<T, F, K, C>
  : UniqueOk<T, F, K, C>
type EntryMap<T> = { [K in keyof T]: EntryData<T[K]> }
type ExplicitMap<T, S extends Snapshot> = {
  [K in S["state"]]: K extends keyof T
    ? [Incoming<T[K]>] extends [never]
      ? Variant<S, K>["data"]
      : Incoming<T[K]>[0]
    : Variant<S, K>["data"]
}
// A child or join supplies its completion data to a declared destination.
type DestinationOk<T, Map, K, Data> = K extends keyof T & keyof Map
  ? T[K] extends StateRow<unknown, unknown>
    ? Fits<K, Data, Map[K]>
    : BareData<K, Map[K]>
  : false
type ChildDoneOk<
  T,
  Map,
  F extends string,
  From,
  M,
  K extends string,
  KBox,
  Target,
  O,
  R,
> = Target extends string
  ? DestinationOk<T, Map, Target, Exit<M, K, KBox>>
  : ChoiceOk<Map, F, From, Exit<M, K, KBox>, O, R, Target>
type ChildOk<T, Map, F extends string, From, N, C, O, R> =
  C extends Child<infer M, infer D, infer S, infer KeyType, boolean>
    ? Fits<C, From, S> extends true
      ? [DeclarationOf<T, N>] extends [C]
        ? All<
            {
              [K in keyof D & string]: ChildDoneOk<T, Map, F, From, M, K, KeyType, D[K], O, R>
            }[keyof D & string]
          >
        : false
      : false
    : false
// A name has one owner. Reusing the same join across group rows is valid.
type JoinOk<T, Map, N, C> =
  C extends Join<infer P, infer D>
    ? [keyof P & ChildNames<T, N>, N & Names<T>, DeclarationOf<T, N, Join>] extends [never, never, C]
      ? DestinationOk<T, Map, D, Results<P>>
      : false
    : false
// A region answers to a name beside the children, so the machine cannot use that name twice.
type RepeatedRegion<T, F extends keyof T, C> =
  C extends Parallel<infer P, unknown> ? keyof P & OtherChildren<T, F> & string : never
type OtherChildren<T, F extends keyof T> =
  | { [G in Exclude<keyof T, F>]: RowChildNames<T[G]> }[Exclude<keyof T, F>]
  | RowTreeNames<T[F]>
// A service reads its state once, at the start. Only a change of input or key restarts it.
// Batches and keyed watches pass IDs, and restart when the selected IDs change.
type Restarts<J> = [J] extends [
  | { readonly input: string }
  | { readonly key: (state: never) => unknown }
  | Provider<{ readonly item: unknown }>,
]
  ? true
  : J extends Provider<{
        readonly watch: true
        readonly key: infer K
        readonly each: infer HasEach
        readonly fail: infer HasFail
      }>
    ? [K] extends [never]
      ? // A watch without replies cannot write an old answer.
        [HasEach, HasFail] extends [false, false]
        ? true
        : false
      : true
    : false
type Lands<C> = Target<Branches<C, false>>
// Automatic rules run before work starts or after an edge that already counts. The activity's
// own replies cannot make it stale.
type Others<Row, K> = Lands<Row[Exclude<keyof Row & string, K>]>
// A shared activity also survives moves between its owners, including re-entry.
type Siblings<T, F, K extends string, P extends string> = {
  [G in keyof T]: T[G] extends { readonly [J in K]: Scope<P> } ? Extract<Others<T[G], K>, F> : never
}[keyof T]
type Changes<T, F extends keyof T, K extends string, C> =
  | Extract<Others<T[F], K>, null>
  | (C extends Scope<infer P> ? Siblings<T, F, K, P> : never)
type Stale<T, F extends keyof T, K extends string, C, From> = C extends {
  readonly kind: "task" | "watch"
  readonly spec: infer J
}
  ? Restarts<J> extends true
    ? false
    : IsVoid<F, From> extends true
      ? false
      : [Changes<T, F, K, C>] extends [never]
        ? false
        : true
  : false
type StaleAdvice<
  F extends string,
  K extends string,
> = `Declare input or key at ${F}.${K}. Its state can change while it runs`
// Both authoring forms share declaration ownership and destination checks.
type DeclarationOk<
  T,
  Map,
  F extends keyof T & string,
  K extends string,
  C extends Declaration,
  From,
  O,
  R,
> =
  C extends Rule<infer D, From>
    ? ChoiceOk<Map, F, From, void, O, R, D>
    : C extends Child
      ? UniqueOk<T, F, K, C> extends true
        ? ChildOk<T, Map, F, From, K, C, O, R>
        : false
      : C extends Join
        ? UniqueOk<T, F, K, C> extends true
          ? JoinOk<T, Map, K, C>
          : false
        : C extends Parallel
          ? [RepeatedRegion<T, F, C>] extends [never]
            ? true
            : false
          : NameOk<T, F, K, C> extends true
            ? Stale<T, F, K, C, From> extends true
              ? false
              : ActivityOk<Map, F, From, C, O, R>
            : false

type CellOk<
  T,
  Map,
  Pub,
  Rep extends string,
  F extends keyof T & string,
  K extends string,
  C,
  From,
> = K extends Rep
  ? false
  : C extends string
    ? C extends keyof Map
      ? BareData<C, Map[C]>
      : false
    : C extends Declaration
      ? DeclarationOk<T, Map, F, K, C, From, unknown, unknown>
      : K extends keyof Pub
        ? ChoiceOk<Map, F, From, Payload<Pub[K]>, unknown, unknown, C>
        : false
// Inferring from an optional property would drop the undefined that the payload may be.
type Payload<E> = E extends Event ? E["data"] : never
type BareCellOk<T, Map, Pub, J extends string, Dest> = Dest extends keyof Map
  ? T[Dest & keyof T] extends StateRow<unknown, unknown>
    ? J extends keyof Pub
      ? Fits<J, Payload<Pub[J]>, InputOf<T[Dest & keyof T]>>
      : false
    : BareData<Dest, Map[Dest]>
  : false
// A bare name goes to another state. To remain, a route says whether the state is entered again.
type SelfNamed<F extends PropertyKey, C> =
  {} extends Record<F, 1> ? false : [C] extends [F | readonly [...unknown[], F]] ? true : false
// Aliases the text, not the problem: errors print an alias by name and would hide the advice.
type SelfAdvice<
  F extends string,
  K extends string,
> = `'${F}' names its own state at ${F}.${K}. Use stay() to update it or to('${F}') to start it again`
type RowInvalid<T, Map, N, Pub, Rep extends string, F extends keyof T & keyof N & string> = {
  [J in keyof N[F] & string]: J extends Rep
    ? J
    : T[F][J & keyof T[F]] extends infer Raw
      ? Raw extends string | readonly [...unknown[], F]
        ? SelfNamed<F, Raw> extends true
          ? J
          : BareCellOk<T, Map, Pub, J, Raw> extends true
            ? never
            : J
        : CellOk<T, Map, Pub, never, F, J, N[F][J], Data<T[F]>> extends true
          ? never
          : J
      : never
}[keyof N[F] & string]
type TableInvalid<T, Map, N, Pub, Rep extends string> = {
  [F in keyof T & keyof N & string]: RowInvalid<T, Map, N, Pub, Rep, F>
}[keyof T & keyof N & string]
/** Data that arrives at a cell, the choice that takes it, and what a mapper there reads. */
interface Arrival<out E, out C, out Reads extends string> {
  readonly data: E
  readonly next: C
  readonly reads: Reads
}
type Arrivals<T, C, Sent> =
  C extends Request<infer _S, infer V, infer J, infer P>
    ? Replied<J, V, P, "(data, result)">
    : C extends Stream<infer _S, infer V, infer J>
      ? Replied<J, V, V, "(data, value)">
      : C extends Timer<infer D> | Rule<infer D>
        ? Arrival<void, D, "(data)">
        : C extends Child<infer M, infer D, infer _S, infer KeyType, boolean>
          ? {
              [K in keyof D & string]: Arrival<Exit<M, K, KeyType>, Passed<T, D[K]>, "(data, result)">
            }[keyof D & string]
          : C extends Join<infer P, infer D>
            ? Arrival<Results<P>, Passed<T, D>, "(data, result)">
            : C extends Declaration
              ? never
              : Arrival<Sent, C, "(data, payload)">
type Replied<J, V, P, Reads extends string> =
  | (J extends { done: infer D } ? Arrival<V, D, Reads> : never)
  | (J extends { each: infer D } ? Arrival<P, D, Reads> : never)
  | (J extends { fail: infer D } ? Arrival<Failure<J>, D, "(data, error)"> : never)
  | (J extends { match: infer M }
      ? { [K in keyof M]: Arrival<Matched<V, K, By<J>>, M[K], Reads> }[keyof M]
      : never)
// The bare name of a child's or join's destination passes the completion data on, like a public event.
type Passed<T, C> = C extends string ? Edge<T, C> : C

/** The cell that an error is about, with the types that its routes have to agree with. */
interface Spot<
  T = unknown,
  Map = unknown,
  F extends string = string,
  J extends string = string,
  C = unknown,
  From = unknown,
  O = unknown,
  R = unknown,
> {
  readonly table: T
  readonly entry: Map
  readonly state: F
  readonly event: J
  readonly at: `${F}.${J}`
  readonly kind: KindName<C>
  readonly data: From
  readonly output: O
  readonly reason: R
}
type KindName<C> = unknown extends C
  ? string
  : C extends { readonly kind: infer Kind extends string }
    ? Kind
    : "event"
/** Every mistake in a cell that does not pass. Each message names its place as state.event. */
type Explain<
  T,
  F extends keyof T & string,
  J extends string,
  C,
  X extends Spot,
  Sent,
  A = Arrivals<T, C, Sent>,
> = [Unread] extends [A["next" & keyof A]]
  ? Problem<Usage<X>>
  : Together<
        | OwnerFault<T, F, J, C>
        | ActivityFault<X, C>
        | (Stale<T, F, J, C, X["data"]> extends true ? Problem<StaleAdvice<F, J>> : never)
        | ArrivalFault<X, A>
      > extends infer Found
    ? [Found] extends [never]
      ? Problem<Usage<X>>
      : Found
    : never
// TypeScript replaces a choice that it cannot accept by every possible choice.
type Unread = string | Unmapped<null>
// It replaces a whole row in the same way, and then reports what is wrong in that row by itself.
type UnreadRow = Unread | { readonly kind: "parallel" }
type Usage<X extends Spot> = X["kind"] extends "task"
  ? `done and fail at ${X["at"]} take a state, to(state, (data, result) => ...) or a list of them. To read the result, declare it: task<Result>()({ ... })`
  : X["kind"] extends "event"
    ? `${X["at"]} takes a state, to(state, (data, payload) => ...), a list of them, or work such as task<Result>()({ ... })`
    : X["kind"] extends "when"
      ? `${X["at"]} takes a state or to(state, (data) => ...)`
      : X["kind"] extends "watch"
        ? `each and fail at ${X["at"]} take a state, to(state, (data, value) => ...) or a list of them`
        : `${X["at"]} takes a state, to(state, (data) => ...) or a list of them`
/** Every problem of a union at once. */
type Together<U> = [U] extends [never]
  ? never
  : (U extends unknown ? (fault: U) => void : never) extends (fault: infer All) => void
    ? All
    : never
type OwnerFault<T, F extends keyof T & string, K extends string, C> = C extends Parallel
  ? Say<`Region '${RepeatedRegion<T, F, C>}' shares its name with another child or region`>
  : C extends Declaration
    ? | (C extends Releases
          ? Say<`'${`${K}.release` & Names<T>}' already names work, and ${F}.${K} needs it to release. Rename one`>
          : never)
      | (C extends Join<infer P>
          ? Say<`${F}.${K} joins a child named '${keyof P & ChildNames<T, K> & string}', and another child has that name. Rename one`>
          : never)
      | ([UniqueOk<T, F, K, C>, C extends Join ? K & Names<T> : never] extends [true, never]
          ? never
          : Problem<`Other work also has the name of ${F}.${K}. Rename one, or share the work in a group`>)
    : never
type ActivityFault<X extends Spot, C> = C extends Declaration
  ? | (Fits<C, X["data"], SourceOf<C>> extends true
        ? never
        : Problem<`${X["at"]} reads other data than '${X["state"]}' stores`>)
    | OptionFault<X["state"], X["data"], X["at"], C>
  : never
type SourceOf<C> =
  C extends Request<infer S, infer _V, infer _J, infer _P>
    ? S
    : C extends Stream<infer S, infer _V, infer _J>
      ? S
      : C extends Timer<infer _D, infer S> | Rule<infer _D, infer S>
        ? S
        : C extends Child<infer _M, infer _D, infer S, infer _K, boolean>
          ? S
          : unknown
type ArrivalFault<X extends Spot, A> =
  A extends Arrival<infer E, infer C, infer Reads>
    ? C extends readonly []
      ? Problem<`${X["at"]} has an empty list. Name at least one state`>
      : C extends readonly [...infer Init, infer Last]
        ? BranchFault<X, E, Reads, typeof skip, Init[number]> | BranchFault<X, E, Reads, never, Last>
        : BranchFault<X, E, Reads, never, C>
    : never
type BranchFault<X extends Spot, E, Reads extends string, Pass, B> = B extends
  | string
  | { readonly to: string | null }
  ? Target<B, X["state"]> extends infer K extends string
    ? K extends keyof X["table"]
      ? BranchOk<X["entry"], X["state"], X["data"], E, X["output"], X["reason"], B, Pass> extends true
        ? never
        : Problem<Misfit<X, E, Reads, Pass, B, K>>
      : string extends K
        ? Problem<`${X["at"]} leads to any string. Write the name of a state`>
        : Problem<`Unknown destination '${K}' at ${X["at"]}`>
    : never
  : B extends History<infer G> | { readonly unknownGroup: infer G extends string }
    ? Problem<`Unknown nested group '${G}' at ${X["at"]}`>
    : Problem<Usage<X>>
/** Why branch B, which leads to the known state K, does not take data E there. */
type Misfit<X extends Spot, E, Reads extends string, Pass, B, K extends string> = B extends
  | string
  | Unmapped<string>
  ? [B, typeof skip] extends [string, Pass]
    ? `'${K}' at ${X["at"]} always applies, so the routes after it never run. Put it last`
    : Carried<X, E, K> extends true
      ? `'${K}' stores the data of ${X["at"]} once you declare it with state<Data>()`
      : `'${K}' stores data that ${X["at"]} does not have. Compute it with ${Compute<B, K, Reads>}`
  : B extends Unmapped<null>
    ? `stay() stores the data of an event, and ${X["at"]} is not one. Compute the data with ${Compute<B, K, Reads>}`
    : B extends Route<infer S, infer Takes, string | null, infer D>
      ? Bare<B, D> extends true
        ? IsUnknown<B, S> extends true
          ? Refused<X, B, K, Reads>
          : `'${K}' takes other data than '${X["state"]}' stores at ${X["at"]}. Compute it with ${Compute<B, K, Reads>}`
        : Fits<B, X["data"], S> extends true
          ? Fits<B, E, Takes> extends true
            ? Returned<X, Pass, B, K, D>
            : X["kind"] extends "event"
              ? `The mapper at ${X["at"]} takes other data than '${X["event"]}' can carry. Give every '${X["event"]}' the same type`
              : IsUnknown<B, E> extends true
                ? `A service can fail with anything, so the mapper at ${X["at"]} must take the error as unknown`
                : `The mapper at ${X["at"]} takes other data than the ${X["kind"]} gives. Declare that type first: ${X["kind"]}<Data>()({ ... })`
          : `The mapper at ${X["at"]} reads other data than '${X["state"]}' stores`
      : Usage<X>
type Compute<B, K extends string, Reads extends string> = B extends { readonly to: null }
  ? `stay(${Reads} => ...)`
  : `to('${K}', ${Reads} => ...)`
// Only an explicit contract can say that a state stores data when its row does not.
type Carried<X extends Spot, E, K> = K extends keyof X["table"] & keyof X["entry"]
  ? X["table"][K] extends StateRow<unknown, unknown>
    ? false
    : IsVoid<K, E> extends true
      ? false
      : Fits<K, E, X["entry"][K]>
  : false
/** Whether a route was written without a mapper. Emission says so, see Edge. */
type Bare<B, D> =
  IsKnown<B, D> extends true ? ([D] extends [Emission<unknown, never>] ? true : false) : false
type Refused<X extends Spot, B, K extends string, Reads extends string> = X["kind"] extends "event"
  ? `'${X["event"]}' can carry other data than '${K}' stores at ${X["at"]}. Compute it with ${Compute<B, K, Reads>}, or give every '${X["event"]}' the same type`
  : X["kind"] extends "join"
    ? `The results of ${X["at"]} do not fit what '${K}' stores. Declare '${K}' with the data of each child under its name`
    : X["kind"] extends "task"
      ? `The result of ${X["at"]} does not fit what '${K}' stores. Return that data from the service, or compute it with ${Compute<B, K, Reads>}`
      : `The result of ${X["at"]} does not fit what '${K}' stores. Compute it with ${Compute<B, K, Reads>}`
/** What is wrong with the value D that a mapper returns. */
type Returned<X extends Spot, Pass, B, K extends string, D> =
  IsUnknown<B, D> extends true
    ? `The mapper at ${X["at"]} returns any or unknown. Give its result the type that '${K}' stores`
    : Fits<B, symbol, D> extends true
      ? `The mapper at ${X["at"]} always returns skip, so its route to '${K}' never applies. Remove that route`
      : [Fits<B, typeof skip, D>, Pass] extends [true, never]
        ? `The last route at ${X["at"]} returns skip, and no route follows it. Return data or refuse(reason)`
        : Fits<B, Reasons<B>, X["reason"]> extends true
          ? Fits<B, Outputs<B>, X["output"]> extends true
            ? IsVoid<B, X["entry"][K & keyof X["entry"]]> extends true
              ? `The mapper at ${X["at"]} returns data, and '${K}' stores none. Declare it with state<Data>()`
              : `The mapper at ${X["at"]} returns other data than '${K}' stores`
            : `The mapper at ${X["at"]} emits an output that the contract does not declare`
          : `The mapper at ${X["at"]} refuses with a reason that the contract does not declare`
type Diagnose<T, Map, N, Pub, Rep extends string> = {
  [F in keyof T & keyof N & string]: T[F] extends StateRow<unknown, unknown>
    ? Raise<DiagnoseRow<T, Map, N, Pub, Rep, F>>
    : DiagnoseRow<T, Map, N, Pub, Rep, F>
}
type DiagnoseRow<T, Map, N, Pub, Rep extends string, F extends keyof T & keyof N & string> = {
  [J in keyof N[F] & string]: [UnreadRow] extends [T[F][J & keyof T[F]]]
    ? unknown
    : SelfNamed<F, T[F][J & keyof T[F]]> extends true
      ? Problem<SelfAdvice<F, J>>
      : CellOk<T, Map, Pub, Rep, F, J, N[F][J], Data<T[F]>> extends true
        ? unknown
        : J extends Rep
          ? Problem<`The event at ${F}.${J} has the name of a private reply. Rename it`>
          : Explain<
              T,
              F,
              J,
              N[F][J],
              Spot<T, Map, F, J, N[F][J], Data<T[F]>, unknown, unknown>,
              Payload<Pub[J & keyof Pub]>
            >
}
// TypeScript points into an object literal, but not into the result of state<T>()({ ... }). There the
// whole row carries the messages of its cells, which puts them in the first line of the error.
type Raise<Row> = {
  [J in keyof Row]: unknown extends Row[J] ? never : (row: Row[J]) => void
}[keyof Row] extends infer Faults
  ? [Faults] extends [never]
    ? unknown
    : [Faults] extends [(row: infer All) => void]
      ? All
      : never
  : never
// State<S> is a function too. Its shape tells it apart from one passed by mistake.
type NotRow = (((...args: never[]) => unknown) & { readonly [shape]?: never }) | readonly unknown[]
export type InvalidRows<T> = {
  [F in keyof T as T[F] extends undefined | NotRow ? F : never]: Problem<"Expected an event table">
}
type ValidWith<T, I, Map, N, Pub, Rep extends string, Invalid = TableInvalid<T, Map, N, Pub, Rep>> = [
  Invalid,
] extends [never]
  ? CheckReach<T, I>
  : Diagnose<T, Map, N, Pub, Rep>
// A cell of a wide type can name any state.
type Leads<R> = R extends unknown
  ? Branches<R[keyof R & string], true> extends infer B
    ? unknown extends B
      ? string
      : Target<B, never>
    : never
  : never
// TypeScript stops after 1,000 steps. Give up before that, and take the rest as reached.
type Reached<G, F, Steps extends 1[] = []> = G[F & keyof G] extends F
  ? F
  : Steps["length"] extends 900
    ? string
    : Reached<G, F | G[F & keyof G], [...Steps, 1]>
// A pattern such as `room-${number}` names no single state that an edge could miss.
type Literal<K> = K extends string ? ({} extends Record<K, 1> ? never : K) : never
export type CheckReach<
  T,
  Starts,
  Dead = Literal<Exclude<keyof T, Reached<{ [F in keyof T]: Leads<T[F]> }, Starts>>>,
> = [Dead] extends [never]
  ? unknown
  : {
      [
        K in Dead & string
      ]: Problem<`No event leads to '${K}'. Add it to starts if an actor can start there`>
    }
type FastEntryMap<T> = [DataRows<T>] extends [never] ? Record<keyof T, void> : EntryMap<T>
export type Valid<T, I> = [Extract<T[keyof T], NotRow>] extends [never]
  ? Normal<T> extends infer N
    ? ValidWith<T, I, FastEntryMap<T>, N, PublicMap<T>, Replies<N>["type"]>
    : never
  : InvalidRows<T>
export type WithShapes<T, N = Normal<T>> = [DataRows<T>] extends [never]
  ? N
  : {
      [F in keyof T]: T[F] extends StateRow<infer S, infer Input>
        ? [keyof T[F] & string] extends [never]
          ? StateRow<S, Input>
          : N[F & keyof N] & StateRow<S, Input>
        : N[F & keyof N]
    }
type InferredFrom<
  T,
  I,
  P extends string,
  S extends Snapshot,
  N,
  G,
  Out extends Event = Replies<N>,
  Dec = AllBranches<N, true>,
> = Machine<
  S,
  Public<T> | Out,
  Outputs<Dec>,
  "when" extends Kinds<N> ? Refusals<N> : Reasons<Dec>,
  WithShapes<T, N>,
  I,
  P | Out["type"],
  G
>
export type Inferred<
  T,
  I,
  P extends string = never,
  S extends Snapshot = States<T>,
  G = undefined,
> = InferredFrom<T, I, P, S, Normal<T>, G>
export type EventNames<T> = PublicKeys<T[keyof T]>

// An explicit contract describes stored states. Use the same entry and activity checks
// as inferred rows, substituting schema inputs only on the way into a state.
export type Entries<T, S extends Snapshot> = S extends Snapshot
  ? S["state"] extends keyof T
    ? [Incoming<T[S["state"]]>] extends [never]
      ? S
      : StateAt<S["state"], Incoming<T[S["state"]]>[0]>
    : S
  : never
type Matches<Row, D> =
  Row extends StateRow<infer S, unknown>
    ? Fits<Row, S, D> extends true
      ? Fits<Row, D, S> extends true
        ? unknown
        : never
      : never
    : unknown
export type Exact<
  T,
  S extends Snapshot,
  E extends Event,
  O,
  R,
  N = Normal<T>,
  Map = ExplicitMap<T, S>,
> = {
  [F in keyof T]: F extends S["state"] & keyof N
    ? string extends keyof T[F]
      ? unknown
      : ExactRow<T, E, O, R, N, Map, F, Variant<S, F>["data"]>
    : never
}
type ExactRow<T, E extends Event, O, R, N, Map, F extends keyof T & keyof N & string, From> = Matches<
  T[F],
  From
> & {
  [J in keyof N[F] & string]?: SelfNamed<F, T[F][J & keyof T[F]]> extends true
    ? Problem<SelfAdvice<F, J>>
    : N[F][J] extends infer C
      ? C extends Declaration
        ? DeclarationOk<T, Map, F, J, C, From, O, R> extends true
          ? unknown
          : Explain<T, F, J, C, Spot<T, Map, F, J, C, From, O, R>, never>
        : J extends E["type"]
          ? ExactEvent<T, Map, F, J, Exclude<C, undefined>, From, Named<E, J>["data"], O, R>
          : Problem<`Unknown event at ${F}.${J}`>
      : never
}
type ExactEvent<T, Map, F extends keyof T & string, J extends string, C, From, Sent, O, R> =
  ChoiceOk<Map, F, From, Sent, O, R, C> extends true
    ? unknown
    : Explain<T, F, J, C, Spot<T, Map, F, J, C, From, O, R>, Sent>
