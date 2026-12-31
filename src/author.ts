import type {
  AllBranches,
  Branches,
  CellValues,
  Kinds,
  Refusals,
  Replies,
  RowReplies,
  ActivityOk,
  Bound,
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
import type { Rule } from "./automatic.js"
import type { Call, CheckStarts } from "./borrow.js"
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
import {
  shape,
  type skip,
  type Refusal,
  type Emission,
  type Accepts,
  type Entry,
  type Expected,
  type BranchOk,
  type ChoiceOk,
  type Direct as Unmapped,
  type Target,
  type One,
  type Outputs,
  type Reasons,
  type Route,
} from "./edge.js"
import type { Result } from "./graph.js"
import type { Scope, Shared } from "./hierarchy.js"
import type { Machine } from "./machine.js"
import {
  invalid,
  type Accepted,
  type All,
  type Event,
  type EventAt,
  type Fits,
  type IsNever,
  type IsUnknown,
  type IsVoid,
  type IsAny,
  type Named,
  type Problem,
  type Say,
  type Snapshot,
  type StateAt,
  type Variant,
} from "./model.js"
import type { Invalid, Schema } from "./schema.js"
import type { History } from "./scope.js"
import type { Stream } from "./watch.js"

// Only the fresh proposal is mutable. Its source snapshot belongs to the caller.
type Proposal = Accepted<Snapshot, unknown> & { data?: unknown }
export type Shape = {
  discard?: true
  schema?: Schema<unknown>
  parse?: (step: Proposal, source: Snapshot) => Result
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
/** The type argument of an instantiation expression survives on its return signature.
 * The private shape distinguishes a declaration from a user function. */
export type Marker<I = never> = { readonly [shape]: { readonly accepts?: readonly [I] } }
export type DataType<S, I = never> = ((value: never) => S) & Marker<I>
export type State<S, I = never> = StateRow<S, I> | DataType<S, I>

// The first signature diagnoses data<T>() and lets the surrounding row keep T.
// The last signature carries T for inference from the valid data<T> expression.
type DataDeclaration = {
  <S>(...args: [] & { readonly "Use f.data<T> without parentheses": never }): DataType<S>
  <S>(value: never): S
} & Marker

// Keep the computed symbol keys inside the pure calls so each declaration can tree-shake.
/** Use data<T> alone for a terminal state or with on(data<T>, events). */
export const data: DataDeclaration = /* @__PURE__ */ (() =>
  Object.freeze(Object.assign(<S>(value?: S) => value, { [shape]: {} })))()

// Only synchronous mappers make decisions. Services deliver their resolved value as data.
type Produced<V> = V extends PromiseLike<unknown> ? Awaited<V> : StoredValue<V>

/** Infer the stored data of a mapper or async service without calling it. */
export function returns<V>(_producer: (...args: never[]) => V): DataType<Produced<V>> {
  return data<Produced<V>>
}

/** Enter without keeping the incoming value. */
export type Discard = { readonly [shape]: { readonly discard: true } }
export const discard: Discard = /* @__PURE__ */ (() =>
  Object.freeze({
    [shape]: {
      discard: true as const,
      parse(step: Proposal) {
        delete step.data
        return step
      },
    },
  }))()

/** Attach transitions and work to a data declaration. No string names are reserved. */
export function on<S, I, const R extends Local<S>, D>(
  type: (DataType<S, I> | Discard) & D,
  events: R,
): R & (D extends Discard ? Discard : StateRow<S, I>)
export function on(type: Marker<unknown> | Discard, events: object): unknown {
  if (!type?.[shape] || !events || typeof events !== "object" || Array.isArray(events))
    invalid("Expected on(data<T>, events), on(discard, events) or on(schema(validator), events)")
  return { ...events, [shape]: type[shape] }
}

export type Definition = Record<string, object>
export type Data<R> = R extends { readonly [shape]: { data: infer S } }
  ? S
  : R extends DataType<infer S, unknown>
    ? S
    : void
/** The input of a row with a schema, in a tuple so that an open input still counts as one. */
export type Incoming<R> =
  R extends State<unknown, infer I> ? (IsNever<R, I> extends true ? never : [I]) : never
// Trusted rows have no input type. Regional seeds use a separate input but no schema.
type Schemas<T> = {
  [K in keyof T]: EntryOf<T[K]>[1] extends "parsed"
    ? T[K] extends { readonly "(regions)": Parallel }
      ? never
      : K
    : never
}[keyof T]
export type ValidationOf<T, F extends string, C> = [Schemas<T>] extends [never]
  ? never
  : ForTarget<Schemas<T>, F, C>
export type ReasonsFor<T, F extends string, C> = Reasons<C> | ValidationOf<T, F, C>["reason"]
// History holds parsed data. Only a branch that produces a value can reach a schema.
type InputBranch<B> = B extends History
  ? never
  : B extends { readonly map: (...args: never[]) => infer D }
    ? IsNever<B, StoredValue<D>> extends true
      ? never
      : B
    : B
type ForTarget<Keys, F extends string, C> = InvalidStep<
  Extract<Target<InputBranch<One<C>>, F>, Keys>
>
type InvalidStep<K> = K extends string
  ? { readonly status: "refused"; readonly reason: Invalid<K> }
  : never
export type Validations<T> = [Schemas<T>] extends [never]
  ? never
  : {
      [F in keyof T & string]: ForTarget<Schemas<T>, F, Branches<T[F][keyof T[F] & string], false>>
    }[keyof T & string]["reason"]
// A trusted row accepts its stored value. A parsed row accepts the schema
// input. Rows marked discard never store data.
type EntryOf<R, D = void, Mode extends "inferred" | "supplied" = "inferred"> = R extends {
  readonly [shape]: { data: infer S; input: infer I }
}
  ? R extends InferredRow<unknown>
    ? Entry<S, Mode>
    : IsNever<R, I> extends true
      ? Entry<S, "trusted">
      : Entry<I, "parsed">
  : R extends DataType<infer S, infer I>
    ? IsNever<R, I> extends true
      ? Entry<S, "trusted">
      : Entry<I, "parsed">
    : Entry<R extends Discard ? void : D, "empty">
type InputOf<R> = R extends Discard ? never : typeof shape extends keyof R ? EntryOf<R>[0] : never
type States<T> = { [K in keyof T & string]: StateAt<K, Data<T[K]>> }[keyof T & string]
type EventData<T, C, Row> = C extends string
  ? C extends keyof T
    ? InputOf<T[C]>
    : never
  : C extends Unmapped<infer K>
    ? K extends keyof T
      ? InputOf<T[K]>
      : InputOf<Row>
    : C extends { to: string | null; map: (source: never, event: infer E) => unknown }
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

// Resolve state data before public events and unbound tasks, which depend on their destinations.
type StoredValue<D> = D extends typeof skip | Refusal<unknown>
  ? never
  : D extends Emission<infer V, unknown>
    ? V
    : D
// Even a mapper that always refuses marks a destination for forwarding at runtime.
// Keep its presence separate from the values that can reach the state.
type Into<C, K extends string, E> = C extends readonly (infer B)[]
  ? Into<B, K, E>
  : K extends Target<C, never>
    ? C extends { readonly map: (...args: never[]) => infer D }
      ? [StoredValue<D>]
      : E
    : never
type Delivered<A, K extends string> =
  A extends Arrival<infer E, infer Branch, string, infer D>
    ? Into<Branch, K, D extends "value" ? [E] : never>
    : never
export interface InferredRow<D> extends StateRow<D> {
  readonly [shape]: { data: D; input: never; inferred: true }
}
// A state must supply every bound service. Infer from their parameter types
// together to intersect the inputs without splitting a single service's union.
type Requirements<R, Fallback, C = Extract<R[keyof R & string], Bound>> = [C] extends [never]
  ? Fallback
  : [C] extends [Request<infer I, unknown, unknown, unknown>]
    ? [IsUnknown<R, I> extends true ? void : I]
    : never
// Discarding an incoming value cannot supply an input a service needs on entry.
export type CanDiscard<R> =
  R extends InferredRow<unknown> ? (Requirements<R, [void]> extends [void] ? true : false) : false
type InferRow<
  R,
  A extends [unknown],
  K extends string,
  S extends Snapshot,
  Z,
  D extends [unknown] = IsNever<R, A[0]> extends true ? Requirements<R, A> : A,
> = [D] extends [never]
  ? IsVoid<K, Sown<K, Z>> extends true
    ? R
    : R & InferredRow<Sown<K, Z>>
  : R & InferredRow<InputData<D[0], K, S, Z>>
type InputData<V, K extends string, S extends Snapshot, Z> = [S] extends [never]
  ? IsAny<K, V> extends true
    ? unknown
    : IsVoid<K, Sown<K, Z>> extends true
      ? IsNever<K, V> extends true
        ? void
        : V
      : Fits<K, V, Sown<K, Z>> extends true
        ? Sown<K, Z>
        : V
  : Variant<S, K>["data"]
/** The state where a machine starts, and the data that it starts with. */
export type Seed<I = unknown, D = unknown> = { readonly state: I; readonly data: D }
// TypeScript asks about any string before it has read the table, and then takes the data as given.
type Sown<K, Z> = [Z] extends [never]
  ? void
  : Z extends Seed<infer I, infer D>
    ? K extends I
      ? D
      : string extends K
        ? D
        : void
    : void
// Skip inference unless a plain row could receive a value or own a bound service.
type Plain<T> = { [K in keyof T]: typeof shape extends keyof T[K] ? never : K }[keyof T]
type Producers<C> = C extends string ? never : C extends Bound ? string : Branches<C, true>
export type ResolveResults<T, S extends Snapshot = never, Z = never> = [
  Plain<T> & (Target<Producers<CellValues<T>>> | Z["state" & keyof Z]),
] extends [never]
  ? T
  : ResolveRows<T, S, Z>
type ResolveRows<T, S extends Snapshot, Z = never, A = Arrivals<CellValues<T>, never>> = {
  [K in keyof T]: T[K] extends Discard | State<unknown, unknown>
    ? T[K]
    : InferRow<T[K], Delivered<A, K & string>, K & string, S, Z>
}

/** The data that a table and a seed supply to the undeclared state K, before the table lists all of K. */
export type Supplied<T, K extends string, Z> = Data<
  InferRow<K extends keyof T ? T[K] : {}, Delivered<Arrivals<CellValues<T>, never>, K>, K, never, Z>
>

// A direct success receives the input of its destination, before any schema transforms it.
type ResultOf<T, F, J> = J extends { done: infer C extends string | Unmapped<string | null> }
  ? Target<C, F> extends infer K extends keyof T
    ? Expected<EntryOf<T[K]>>
    : void
  : void
type Complete<T, F, C> =
  C extends Request<infer S, infer _V, infer J, infer P>
    ? J extends Provider<{ infer: true }>
      ? Request<S, ResultOf<T, F, J>, J, P> & (C extends Scope<infer Path> ? Scope<Path> : {})
      : C
    : C
type Normal<T> = [Extract<CellValues<T>, { spec: Provider<{ infer: true }> }>] extends [never]
  ? T
  : { [F in keyof T]: NormalRow<T, F, T[F]> }
// Keep the named state declaration for downstream declaration emit. A mapped
// symbol key would force consumers to import the private shape symbol.
type NormalRow<T, F, R> = [
  Extract<R[keyof R & string], { spec: Provider<{ infer: true }> }>,
] extends [never]
  ? R
  : { [J in keyof R & string]: Complete<T, F, R[J]> } & (R extends StateRow<infer S, infer I>
      ? StateRow<S, I>
      : {})
export type Outcomes<T> = [Kinds<T>] extends [never]
  ? never
  : Normal<T> extends infer N
    ? { [F in keyof N]: RowReplies<N[F]> }[keyof N]
    : never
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
type EntryMap<T> = { [K in keyof T]: EntryOf<T[K]> }
type ExplicitMap<T, S extends Snapshot> = {
  [K in S["state"]]: K extends keyof T ? EntryOf<T[K], Variant<S, K>["data"], "supplied"> : never
}
type ChildDoneOk<TMap, F extends string, From, M, K extends string, KBox, Target, O, R> = ChoiceOk<
  TMap,
  F,
  From,
  Exit<M, K, KBox>,
  O,
  R,
  Target
>
type ChildOk<T, Map, F extends string, From, N, C, O, R> =
  C extends Child<infer M, infer D, infer S, infer KeyType, boolean>
    ? Fits<C, From, S> extends true
      ? [DeclarationOf<T, N>] extends [C]
        ? All<
            {
              [K in keyof D & string]: ChildDoneOk<Map, F, From, M, K, KeyType, D[K], O, R>
            }[keyof D & string]
          >
        : false
      : false
    : false
// A name has one owner. Reusing the same join across group rows is valid.
type JoinOk<T, Map, N, C> =
  C extends Join<infer P, infer D>
    ? [keyof P & ChildNames<T, N>, N & Names<T>, DeclarationOf<T, N, Join>] extends [
        never,
        never,
        C,
      ]
      ? D extends keyof Map
        ? Accepts<Map[D], Results<P>, D>
        : false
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
  : C extends Declaration
    ? DeclarationOk<T, Map, F, K, C, From, unknown, unknown>
    : K extends keyof Pub
      ? ChoiceOk<Map, F, From, Payload<Pub[K]>, unknown, unknown, C>
      : false
// Inferring from an optional property would drop the undefined that the payload may be.
type Payload<E> = E extends Event ? E["data"] : never
type BareCellOk<Map, Pub, J extends string, Dest> = Dest extends keyof Map
  ? J extends keyof Pub
    ? Accepts<Map[Dest], Payload<Pub[J]>, J>
    : false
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
    : N[F][J] extends infer Raw
      ? Raw extends string | readonly [...unknown[], F]
        ? SelfNamed<F, Raw> extends true
          ? J
          : BareCellOk<Map, Pub, J, Raw> extends true
            ? never
            : J
        : CellOk<T, Map, Pub, never, F, J, Raw, Data<T[F]>> extends true
          ? never
          : J
      : never
}[keyof N[F] & string]
type TableInvalid<T, Map, N, Pub, Rep extends string> = {
  [F in keyof T & keyof N & string]: RowInvalid<T, Map, N, Pub, Rep, F>
}[keyof T & keyof N & string]
// Values define the destination's data. Inputs take their type from the destination.
// A signal only stores its payload when the destination declares data.
type Delivery = "value" | "input" | "signal"
/** Data that arrives at a cell, the choice that takes it, and what a mapper there reads. */
interface Arrival<out E, out C, out Reads extends string, out D extends Delivery = "value"> {
  readonly data: E
  readonly next: C
  readonly reads: Reads
  readonly delivery: D
}
type Arrivals<C, Sent> =
  C extends Request<infer _S, infer V, infer J, infer P>
    ? Replied<J, V, P, "(data, result)">
    : C extends Stream<infer _S, infer V, infer J>
      ? Replied<J, V, V, "(data, value)">
      : C extends Call<infer _S, never, infer V, infer J>
        ? Replied<J, V, never, "(data, result)">
        : C extends Timer<infer D> | Rule<infer D>
          ? Arrival<void, D, "(data)", "input">
          : C extends Child<infer M, infer D, infer _S, infer KeyType, boolean>
            ? {
                [K in keyof D & string]: Arrival<Exit<M, K, KeyType>, D[K], "(data, result)">
              }[keyof D & string]
            : C extends Join<infer P, infer D>
              ? Arrival<{ readonly [N in keyof P]: Results<P>[N] }, D, "(data, result)">
              : C extends Declaration
                ? never
                : Arrival<Sent, C, "(data, payload)", "input">
type Replied<J, V, P, Reads extends string> =
  | (J extends { done: infer D }
      ? Arrival<V, D, Reads, J extends Provider<{ infer: true }> ? "input" : "value">
      : never)
  | (J extends { each: infer D } ? Arrival<P, D, Reads> : never)
  | (J extends { fail: infer D } ? Arrival<Failure<J>, D, "(data, error)", "signal"> : never)
  | (J extends { match: infer M }
      ? {
          [K in keyof M]: Arrival<
            Matched<V, K, By<J>>,
            M[K],
            Reads,
            J extends { by: string } ? "value" : "signal"
          >
        }[keyof M]
      : never)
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
  A = Arrivals<C, Sent>,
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
type Usage<X extends Spot> = X["kind"] extends "call"
  ? `done and fail at ${X["at"]} take a state, a mapped route or a list of routes`
  : X["kind"] extends "task"
    ? `done and fail at ${X["at"]} take a state, to(state, (data, result) => ...) or a list of them. To read the result, declare it: task(data<Result>, { ... })`
    : X["kind"] extends "event"
      ? `${X["at"]} takes a state, to(state, (data, payload) => ...), a list of them, or work such as task(data<Result>, { ... })`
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
      : C extends Timer<infer _D, infer S> | Rule<infer _D, infer S> | Call<infer S, never, unknown>
        ? S
        : C extends Child<infer _M, infer _D, infer S, infer _K, boolean>
          ? S
          : unknown
type ArrivalFault<X extends Spot, A> =
  A extends Arrival<unknown, infer C, string, Delivery>
    ? C extends readonly []
      ? Problem<`${X["at"]} has an empty list. Name at least one state`>
      : C extends readonly [...infer Init, infer Last]
        ? BranchFault<X, A, typeof skip, Init[number]> | BranchFault<X, A, never, Last>
        : BranchFault<X, A, never, C>
    : never
type BranchFault<
  X extends Spot,
  A extends Arrival<unknown, unknown, string, Delivery>,
  Pass,
  B,
> = B extends string | { readonly to: string | null }
  ? Target<B, X["state"]> extends infer K extends string
    ? K extends keyof X["table"]
      ? BranchOk<
          X["entry"],
          X["state"],
          X["data"],
          A["data"],
          X["output"],
          X["reason"],
          B,
          Pass,
          A["delivery"]
        > extends true
        ? never
        : Problem<Misfit<X, A["data"], A["reads"], Pass, B, K>>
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
  | Unmapped<string | null>
  ? [Pass] extends [never]
    ? Carried<X, E, K> extends true
      ? `'${K}' stores the data of ${X["at"]} once you declare it with data<Data>`
      : true extends IsUnknown<K, E> | IsVoid<K, E>
        ? `'${K}' stores data that ${X["at"]} does not have. Compute it with ${Compute<B, K, Reads>}`
        : Refused<X, B, K, Reads>
    : `'${K}' at ${X["at"]} always applies, so the routes after it never run. Put it last`
  : B extends Route<infer S, infer Takes, string | null, infer D>
    ? Fits<B, X["data"], S> extends true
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
  ? X["table"][K] extends State<unknown, unknown>
    ? false
    : IsVoid<K, E> extends true
      ? false
      : Fits<K, E, Expected<X["entry"][K]>>
  : false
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
    : [Extract<D, PromiseLike<unknown>>] extends [never]
      ? ReturnedNow<X, Pass, B, K, D>
      : `The mapper at ${X["at"]} returns a promise, and a mapper cannot wait. Await it in work such as run(service, { ... })`
type ReturnedNow<X extends Spot, Pass, B, K extends string, D> =
  Fits<B, symbol, D> extends true
    ? `The mapper at ${X["at"]} always returns skip, so its route to '${K}' never applies. Remove that route`
    : [Fits<B, typeof skip, D>, Pass] extends [true, never]
      ? `The last route at ${X["at"]} returns skip, and no route follows it. Return data or refuse(reason)`
      : Fits<B, Reasons<B>, X["reason"]> extends true
        ? Fits<B, Outputs<B>, X["output"]> extends true
          ? IsVoid<B, Expected<X["entry"][K & keyof X["entry"]]>> extends true
            ? `The mapper at ${X["at"]} returns data, and '${K}' stores none. Declare it with data<Data>`
            : `The mapper at ${X["at"]} returns other data than '${K}' stores`
          : `The mapper at ${X["at"]} emits an output that the contract does not declare`
        : `The mapper at ${X["at"]} refuses with a reason that the contract does not declare`
type Diagnose<T, Map, N, Pub, Rep extends string> = {
  [F in keyof T & keyof N & string]: T[F] extends InferredRow<unknown>
    ? DiagnoseRow<T, Map, N, Pub, Rep, F>
    : T[F] extends State<unknown, unknown>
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
// TypeScript points into an object literal, but not into the result of on(data<T>, { ... }). There the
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
type ValidWith<
  T,
  I,
  Map,
  N,
  Pub,
  Rep extends string,
  Invalid = TableInvalid<T, Map, N, Pub, Rep>,
> = [Invalid] extends [never] ? CheckReach<T, I> & CheckStarts<N> : Diagnose<T, Map, N, Pub, Rep>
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
// A destructured, unannotated parameter can infer { field: any } before the
// table has supplied the source. Require an annotation when that happens.
type UntypedRead<B> =
  B extends Route<infer S, infer _E, infer _K, infer _D>
    ? { [K in keyof S]-?: 0 extends 1 & S[K] ? true : never }[keyof S]
    : never
type CheckReads<T> = [Extract<T[keyof T], InferredRow<unknown>>] extends [never]
  ? unknown
  : {
      [
        F in keyof T & string as T[F] extends InferredRow<unknown>
          ? true extends UntypedRead<Branches<T[F][keyof T[F] & string], true>>
            ? F
            : never
          : never
      ]: Problem<`A mapper in '${F}' reads any. Declare the state with f.on(f.data<T>, { ... }) or type the parameter`>
    }
export type Valid<T, I> = [Extract<T[keyof T], NotRow>] extends [never]
  ? Normal<T> extends infer N
    ? ValidWith<T, I, EntryMap<T>, N, PublicMap<T>, Replies<N>["type"]> & CheckReads<T>
    : never
  : InvalidRows<T>
export type WithShapes<T> = Normal<T>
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
  ("when" extends Kinds<N> ? Refusals<N> : Reasons<Dec>) | Validations<N>,
  N,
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
type Matches<Row, D> = Row extends Discard
  ? IsVoid<Row, D> extends true
    ? unknown
    : never
  : Row extends State<infer S, unknown>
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
> = CheckStarts<N> & {
  [F in keyof T]: F extends S["state"] & keyof N
    ? string extends keyof T[F]
      ? unknown
      : ExactRow<T, E, O, R, N, Map, F, Variant<S, F>["data"]>
    : never
}
type ExactRow<
  T,
  E extends Event,
  O,
  R,
  N,
  Map,
  F extends keyof T & keyof N & string,
  From,
> = Matches<T[F], From> & {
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
