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
  CheckActivity,
  Local,
  Provider,
  Request,
  RowEventKeys,
  Timer,
  Declaration,
  Names,
  ChildModel,
} from "./activity.js"
import type { Stream } from "./watch.js"
import {
  shape,
  type skip,
  type BareData,
  type BranchOk,
  type ChoiceOk,
  type Destinations,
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
  type IsNever,
  type IsUnknown,
  type IsVoid,
  type Named,
  type Problem,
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
type CheckUnique<T, F extends keyof T, K extends string, C extends Declaration> =
  C extends Rule<unknown>
    ? unknown
    : [OtherOwner<T, F, K, UniqueKind<C["kind"]>>] extends [never]
      ? unknown
      : Shared<T, F, K, UniqueKind<C["kind"]>> extends true
        ? unknown
        : Problem<"Duplicate activity name">
// Automatic rules belong to a row. A running activity name identifies one owner.
type CheckName<T, F extends keyof T, K extends string, C extends Declaration> = C extends {
  readonly spec: Provider<{ readonly release: unknown }>
}
  ? `${K}.release` extends Names<T>
    ? Problem<"Release name already taken">
    : CheckUnique<T, F, K, C>
  : CheckUnique<T, F, K, C>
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
type Destination<T, Map, K, Data> = DestinationOk<T, Map, K, Data> extends true ? K : never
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
type CheckChild<T, Map, F extends string, From, N, C, O, R> =
  C extends Child<infer M, infer D, infer S, infer KeyType, boolean>
    ? Fits<C, From, S> extends true
      ? [DeclarationOf<T, N>] extends [C]
        ? All<
            {
              [K in keyof D & string]: ChildDoneOk<T, Map, F, From, M, K, KeyType, D[K], O, R>
            }[keyof D & string]
          > extends true
          ? unknown
          : {
              readonly done: {
                [K in keyof D & string]: ChildDoneOk<
                  T,
                  Map,
                  F,
                  From,
                  M,
                  K,
                  KeyType,
                  D[K],
                  O,
                  R
                > extends true
                  ? D[K]
                  : never
              }
            }
        : Problem<"Conflicting child declaration">
      : Problem<"Child source mismatch">
    : never
// A name has one owner. Reusing the same join across group rows is valid.
type CheckJoin<T, Map, N, C> =
  C extends Join<infer P, infer D>
    ? [keyof P & ChildNames<T, N>, N & Names<T>, DeclarationOf<T, N, Join>] extends [never, never, C]
      ? DestinationOk<T, Map, D, Results<P>> extends true
        ? unknown
        : { readonly done: Destination<T, Map, D, Results<P>> }
      : Problem<"Conflicting child declaration">
    : never
// A region answers to a name beside the children, so the machine cannot use that name twice.
type CheckRegions<T, F extends keyof T, N, Taken = N & OtherChildren<T, F>> = [Taken] extends [never]
  ? unknown
  : Problem<`Region '${Taken & string}' shares its name with another child or region`>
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
type StaleProblem<
  F extends string,
  K extends string,
> = Problem<`Declare input or key at ${F}.${K}. Its state can change while it runs`>
// Both authoring forms share declaration ownership and destination checks.
type CheckDeclaration<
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
    ? ChoiceOk<Map, F, From, void, O, R, D> extends true
      ? unknown
      : never
    : C extends Child
      ? CheckUnique<T, F, K, C> extends infer U
        ? unknown extends U
          ? CheckChild<T, Map, F, From, K, C, O, R>
          : U
        : never
      : C extends Join
        ? CheckUnique<T, F, K, C> extends infer U
          ? unknown extends U
            ? CheckJoin<T, Map, K, C>
            : U
          : never
        : C extends Parallel<infer P, unknown>
          ? CheckRegions<T, F, keyof P>
          : CheckName<T, F, K, C> extends infer U
            ? unknown extends U
              ? Stale<T, F, K, C, From> extends true
                ? StaleProblem<F, K>
                : CheckActivity<Map, F, From, C, O, R>
              : U
            : never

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
      ? unknown extends CheckDeclaration<T, Map, F, K, C, From, unknown, unknown>
        ? true
        : false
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
type Explain<
  T,
  F extends keyof T & string,
  J extends string,
  C,
  From,
  Missing = Exclude<Destinations<C, never>, keyof T>,
> = [Missing] extends [never]
  ? Stale<T, F, J, C, From> extends true
    ? StaleProblem<F, J>
    : C extends Parallel<infer P, unknown>
      ? CheckRegions<T, F, keyof P>
      : Mismatch<T, `${F}.${J}`, Unfilled<T, C>, Misfits<EntryMap<T>, F, From, C>, C>
  : Problem<`Unknown destination '${Missing & string}' at ${F}.${J}`>
// A bare name of a private reply enters a state that waits for data nobody computed.
type Unfilled<T, C> =
  Branches<C, true> extends infer B
    ? B extends string
      ? Needy<T, B>
      : B extends Unmapped<infer K extends string>
        ? Needy<T, K>
        : never
    : never
type Needy<T, K> = K extends keyof T ? (T[K] extends StateRow<unknown, unknown> ? K : never) : never
// The destinations whose mapper returns something else than they store.
type Misfits<Map, F extends string, From, C> =
  Branches<C, true> extends infer B
    ? B extends Route<infer _S, infer E, infer K, infer _D>
      ? BranchOk<Map, F, From, E, unknown, unknown, B, typeof skip> extends true
        ? never
        : K extends null
          ? F
          : K
      : never
    : never
type Mismatch<T, At extends string, Bare, Mapped, C> = [Bare] extends [never]
  ? [string] extends [Mapped]
    ? C extends { readonly kind: "task" }
      ? Problem<`done and fail at ${At} take a state, to(state, (data, result) => ...) or a list of them. To read the result, declare it: task<Result>()({ ... })`>
      : Problem<`Check input and destination data at ${At}`>
    : [Mapped] extends [never]
      ? Problem<`Check input and destination data at ${At}`>
      : [Needy<T, Mapped>] extends [never]
        ? Problem<`The mapper at ${At} returns data, and '${Mapped & string}' stores none. Declare it with state<Data>()`>
        : Problem<`The mapper at ${At} returns other data than '${Mapped & string}' stores`>
  : Problem<`'${Bare & string}' stores data that ${At} does not have. Compute it with to('${Bare & string}', ${Reads<C, Bare>} => ...)`>
/** What a mapper on this route receives, so that the advice shows where the error or the result is. */
type Reads<C, Bare> = C extends { readonly kind: "task"; readonly spec: infer J }
  ? J extends { readonly fail: infer X }
    ? [Extract<Destinations<X, never>, Bare>] extends [never]
      ? "(data, result)"
      : "(data, error)"
    : "(data, result)"
  : "(data)"
type Diagnose<T, Map, N, Pub, Rep extends string> = {
  [F in keyof T & keyof N & string]: T[F] extends StateRow<unknown, unknown>
    ? Raise<DiagnoseRow<T, Map, N, Pub, Rep, F>>
    : DiagnoseRow<T, Map, N, Pub, Rep, F>
}
type DiagnoseRow<T, Map, N, Pub, Rep extends string, F extends keyof T & keyof N & string> = {
  [J in keyof N[F] & string]: SelfNamed<F, T[F][J & keyof T[F]]> extends true
    ? Problem<SelfAdvice<F, J>>
    : CellOk<T, Map, Pub, Rep, F, J, N[F][J], Data<T[F]>> extends true
      ? unknown
      : Explain<T, F, J, N[F][J], Data<T[F]>>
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
    : N[F][J] extends Declaration
      ? CheckDeclaration<T, Map, F, J, N[F][J], From, O, R>
      : J extends E["type"]
        ? ChoiceOk<Map, F, From, Named<E, J>["data"], O, R, Exclude<N[F][J], undefined>> extends true
          ? unknown
          : Explain<T, F, J, N[F][J], From>
        : Problem<`Unknown event at ${F}.${J}`>
}
