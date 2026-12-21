import type { Start as Begin, ValidStart } from "./request.js"
import type { Schema } from "./schema.js"
import type { Rule } from "./automatic.js"
import type { Scope, Shared } from "./hierarchy.js"
import type {
  AllDecisions,
  Branches,
  CellValues,
  Refusals,
  Replies,
  RowReplies,
  CheckActivity,
  Handler,
  Local,
  PromiseMethod,
  Provider,
  Request,
  RowEventKeys,
  Scheduled,
  Timer,
  Declaration,
  Names,
} from "./activity.js"
import type { Stream } from "./watch.js"
import {
  decision,
  shape,
  to,
  type BareData,
  type ChoiceOk,
  type Destinations,
  type Keys,
  type One,
  type Target,
  type Outputs,
  type Reasons,
  type Route,
} from "./edge.js"
import type { Child, ChildNames, DeclarationOf, Join, Results } from "./child.js"
import type { Machine } from "./machine.js"
import { payload, type Tagged, type Input, type StateOf, type Untagged, type Variant } from "./model.js"

type Problem<M extends string> = { readonly [K in M]: never }
declare const scalar: unique symbol
export type ValueField<V> = { readonly value: V; readonly [scalar]?: true }
export type Scalar<T> = typeof scalar extends keyof T
  ? T extends ValueField<infer V>
    ? V
    : never
  : never
export type Unwrap<T> = typeof scalar extends keyof T ? Scalar<T> : T

export type Shape = {
  schema?: Schema<object>
  project: (input: unknown) => Record<string, unknown>
  parse?: (fields: object, previous?: Tagged) => object
}
export type StateRow<S, I = never> = {
  readonly [shape]: { fields: S; input: I }
}
export type State<S, I = never> = {
  <const R extends Local<S>>(row: R): R & StateRow<S, I>
  readonly to: <const K extends string, const D>(
    target: K,
    map: (state: S) => D,
  ) => Route<S, unknown, K, D>
}

export type Named<T> = { [K in keyof T as string extends K ? never : K]: T[K] }
type IsFunction<T> = 0 extends 1 & T ? false : T extends (...args: never[]) => unknown ? true : false
type HasFunction<S> = {
  [K in keyof S]-?: true extends IsFunction<S[K]> ? K : never
}[keyof S]
type CheckError<S> = "name" extends keyof S
  ? S extends Error
    ? "stack" extends keyof S
      ? S
      : never
    : never
  : never
export type InvalidFields<S> = S extends object
  ? S extends readonly unknown[] | ((...args: never[]) => unknown)
    ? S
    : string extends keyof S
      ? "_tag" extends keyof Named<S>
        ? S
        : unknown extends S[string]
          ? [HasFunction<Named<S>>] extends [never]
            ? never
            : S
          : S
      : "_tag" extends keyof S
        ? S
        : [unknown] extends [S[keyof S]]
          ? [HasFunction<S>] extends [never]
            ? CheckError<S>
            : S
          : [Extract<S[keyof S], (...args: never[]) => unknown>] extends [never]
            ? CheckError<S>
            : [HasFunction<S>] extends [never]
              ? CheckError<S>
              : S
  : S

/** Trusted records keep their enumerable fields. Primitive actions and results use { value }. */
export function state<S extends object>(
  ...args: [InvalidFields<S>] extends [never] ? [] : [never]
): State<S>
export function state<V extends string | number | boolean | bigint | null>(): State<ValueField<V>>
export function state(): unknown {
  return row({
    project(input) {
      // A payload is data, even when it came from a tagged record or a decision.
      const { _tag, [decision]: _, ...data } = payload(input)
      return data
    },
  })
}

export function row(fields: Shape): unknown {
  return Object.assign((row: object) => ({ ...row, [shape]: fields }), { to })
}

export type Definition = Record<string, object>
type Fields<R> = R extends StateRow<infer S, unknown> ? S : void
type Incoming<R> = R extends StateRow<unknown, infer I> ? I : never
type InputOf<R> = R extends StateRow<infer S, infer I> ? ([I] extends [never] ? S : I) : never
type StateAt<R, F extends string> = { readonly _tag: F } & (R extends StateRow<infer S, unknown>
  ? Readonly<S>
  : unknown)
type States<T> = { [K in keyof T & string]: StateAt<T[K], K> }[keyof T & string]
export type Fallbacks<T, S = States<T>> = Record<
  string,
  Begin | Handler<S> | readonly Handler<S>[] | Scheduled<S> | Child<unknown, unknown, S> | Join
>
type EventData<T, C> =
  C extends Begin<infer B>
    ? EventData<T, B>
    : C extends string
      ? C extends keyof T
        ? InputOf<T[C]>
        : never
      : C extends Route<infer _S, infer E, infer _K, infer _D>
        ? E extends object
          ? E
          : never
        : C extends readonly (infer B)[]
          ? EventData<T, B>
          : never
type Site<T, R, J> = R extends unknown ? (J extends keyof R ? EventData<T, R[J]> : never) : never
type PublicKeys<R> = R extends unknown ? RowEventKeys<R> : never
type PublicMap<T, R = T[keyof T]> = {
  [K in PublicKeys<R>]: { readonly _tag: K } & (Site<T, R, K> extends infer E
    ? [E] extends [never]
      ? unknown
      : Readonly<E>
    : never)
}
type Public<T, M = PublicMap<T>> = M[keyof M]

type Edge<T, C, Private extends boolean = false> = C extends string
  ? C extends keyof T
    ? Private extends true
      ? Incoming<T[C]> extends infer In
        ? [In] extends [never]
          ? C
          : Route<In, unknown, C, In>
        : never
      : InputOf<T[C]> extends infer In
        ? [In] extends [never]
          ? C
          : Route<unknown, In, C, In>
        : never
    : C
  : C extends readonly unknown[]
    ? { [K in keyof C]: Edge<T, C[K], Private> }
    : C

// A single bare task success supplies trusted fields. Schemas read the current source state.
type Direct<T, J> = J extends { done: infer K extends keyof T & string }
  ? T[K] extends StateRow<unknown, never>
    ? K
    : never
  : never
type Value<T, J, V> = [V] extends [never]
  ? [Direct<T, J>] extends [never]
    ? void
    : Unwrap<Fields<T[Direct<T, J>]>>
  : V
type Reply<T, J, V> = [Direct<T, J>] extends [never]
  ? V
  : V extends object
    ? V & { readonly _tag?: never }
    : V
type Success<T, J, D, V> =
  D extends Direct<T, J>
    ? Route<
        unknown,
        V,
        D & string,
        D extends keyof T ? (typeof scalar extends keyof Fields<T[D]> ? ValueField<V> : V) : never
      >
    : Edge<T, D, true>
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
type Mark<T, B> =
  Edge<T, B> extends infer E ? (E extends string ? Route<unknown, unknown, E, {}> : E) : never
type Cell<T, C, HasSchema extends boolean> =
  C extends Begin<infer B, infer P>
    ? ValidStart<T, P> extends true
      ? Mark<T, B> & C
      : { invalidRequest: true }
    : C extends { readonly to: string | null }
      ? C
      : C extends Declaration
        ? C extends Request<infer S, infer V, infer J, infer P>
          ? HasSchema extends false
            ? [Direct<T, J>] extends [never]
              ? [V] extends [never]
                ? Request<S, void, J, P>
                : C
              : Value<T, J, V> extends infer Val
                ? Request<S, Reply<T, J, Val>, Routes<T, J, Val>, P>
                : never
            : Value<T, J, V> extends infer Val
              ? Request<S, Reply<T, J, Val>, Routes<T, J, Val>, P>
              : never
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
type NeedsNormal<T> =
  | Extract<CellValues<T>, Begin>
  | Extract<T[keyof T], StateRow<unknown, unknown>>
  | Extract<CellValues<T>, { readonly kind: "task"; readonly result?: (source: never) => never }>
type NormalRow<T, R, HasSchema extends boolean> = [
  Extract<
    R[keyof R & string],
    | Begin
    | (HasSchema extends false
        ? string | readonly unknown[] | { readonly kind: "task" }
        : string | readonly unknown[] | { readonly kind: "task" | "watch" | "when" | "timer" })
  >,
] extends [never]
  ? R
  : { [J in keyof R & string]: Cell<T, R[J], HasSchema> }
type Normal<T> = [NeedsNormal<T>] extends [never]
  ? T
  : [Incoming<T[keyof T]>] extends [never]
    ? { [F in keyof T]: NormalRow<T, T[F], false> }
    : { [F in keyof T]: NormalRow<T, T[F], true> }
export type Outcomes<T> = [Extract<CellValues<T>, Declaration>] extends [never]
  ? never
  : Normal<T> extends infer N
    ? { [F in keyof N]: RowReplies<N[F]> }[keyof N]
    : never
// Every mapper reads the stored output of its source and supplies the input of its destination.
type EntryFields<R> = [Incoming<R>] extends [never] ? Fields<R> : Incoming<R>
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
type PromiseConflict<K extends string> = Problem<`Task "${K}" conflicts with a Promise method`>
type CheckName<T, F extends keyof T, K extends string, C extends Declaration> = [K, C] extends [
  PromiseMethod,
  { kind: "task" },
]
  ? PromiseConflict<K>
  : C extends {
        readonly spec: Provider<{ readonly release: unknown }>
      }
    ? `${K}.release` extends Names<T>
      ? Problem<"Release name already taken">
      : CheckUnique<T, F, K, C>
    : CheckUnique<T, F, K, C>
type EntryMap<T> = { [K in keyof T]: EntryFields<T[K]> }
type UntaggedEach<V> = V extends Tagged ? Untagged<V> : never
type ExplicitMap<T, S extends Tagged> = {
  [K in S["_tag"]]: K extends keyof T
    ? [Incoming<T[K]>] extends [never]
      ? UntaggedEach<Variant<S, K>>
      : Incoming<T[K]>
    : UntaggedEach<Variant<S, K>>
}
// A child or join supplies its completion fields to a declared destination.
type DestinationOk<T, Map, K, Data> = K extends keyof T & keyof Map
  ? T[K] extends StateRow<unknown, unknown>
    ? [Data] extends [Map[K]]
      ? true
      : false
    : BareData<Map[K]>
  : false
type Destination<T, Map, K, Data> = DestinationOk<T, Map, K, Data> extends true ? K : never
type ChildExitPayload<M, K extends string, KBox> = [KBox] extends [never]
  ? { readonly _tag: `${string}.done.${K}` } & UntaggedEach<Extract<StateOf<M>, { _tag: K }>>
  : KBox extends readonly [infer KeyType]
    ? { readonly id: KeyType; readonly value: Extract<StateOf<M>, { _tag: K }> }
    : never
type ChildDoneOk<
  T,
  Map,
  F extends string,
  From extends Tagged,
  M,
  K extends string,
  KBox,
  Target,
  O,
  R,
> = Target extends string
  ? [KBox] extends [never]
    ? DestinationOk<T, Map, Target, UntaggedEach<Extract<StateOf<M>, { _tag: K }>>>
    : KBox extends readonly [infer KeyType]
      ? DestinationOk<
          T,
          Map,
          Target,
          { readonly id: KeyType; readonly value: Extract<StateOf<M>, { _tag: K }> }
        >
      : false
  : ChoiceOk<Map, F, From, ChildExitPayload<M, K, KBox>, O, R, Target>
type CheckChild<T, Map, F extends string, From extends Tagged, N, C, O, R> =
  C extends Child<infer M, infer D, infer S, infer KeyType, boolean>
    ? [From] extends [S]
      ? [DeclarationOf<T, N>] extends [C]
        ? [
            {
              [K in keyof D & string]: ChildDoneOk<T, Map, F, From, M, K, KeyType, D[K], O, R>
            }[keyof D & string],
          ] extends [true]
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
type Lands<C> = Target<C extends Begin<infer B> ? One<B> : Branches<C, false>>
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
    : [Exclude<Keys<From>, "_tag">] extends [never]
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
  From extends Tagged,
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
  From extends Tagged,
> = K extends Rep
  ? false
  : C extends string
    ? C extends keyof Map
      ? BareData<Map[C]>
      : false
    : C extends Declaration
      ? unknown extends CheckDeclaration<T, Map, F, K, C, From, Tagged, unknown>
        ? true
        : false
      : K extends keyof Pub
        ? ChoiceOk<Map, F, From, Pub[K], Tagged, unknown, C>
        : false
type BareCellOk<T, Map, Pub, J extends string, Dest extends string> = Dest extends keyof Map
  ? [Map[Dest]] extends [void]
    ? true
    : InputOf<T[Dest & keyof T]> extends infer In
      ? [In] extends [never]
        ? BareData<Map[Dest]>
        : J extends keyof Pub
          ? [Untagged<Pub[J]>] extends [Readonly<In>]
            ? true
            : false
          : false
      : false
  : false
type RowInvalid<T, Map, N, Pub, Rep extends string, F extends keyof T & keyof N & string> = {
  [J in keyof N[F] & string]: J extends Rep
    ? J
    : T[F][J & keyof T[F]] extends infer Raw
      ? Raw extends string
        ? BareCellOk<T, Map, Pub, J, Raw> extends true
          ? never
          : J
        : CellOk<T, Map, Pub, never, F, J, N[F][J], StateAt<T[F], F>> extends true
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
> = [J, C] extends [PromiseMethod, { kind: "task" }]
  ? PromiseConflict<J>
  : C extends { invalidRequest: true }
    ? Problem<`Choose valid completion states at ${F}.${J}`>
    : [Missing] extends [never]
      ? Stale<T, F, J, C, From> extends true
        ? StaleProblem<F, J>
        : Problem<`Check input and destination fields at ${F}.${J}`>
      : Problem<`Unknown destination "${Missing & string}" at ${F}.${J}`>
type Diagnose<T, Map, N, Pub, Rep extends string> = {
  [F in keyof T & keyof N & string]: {
    [J in keyof N[F] & string]: CellOk<T, Map, Pub, Rep, F, J, N[F][J], StateAt<T[F], F>> extends true
      ? unknown
      : Explain<T, F, J, N[F][J], StateAt<T[F], F>>
  }
}
export type InvalidRows<T> = {
  [
    F in keyof T as T[F] extends undefined | ((...args: never[]) => unknown) | readonly unknown[]
      ? F
      : never
  ]: Problem<"Expected an event table">
}
type ValidWith<T, Map, N, Pub, Rep extends string> = [TableInvalid<T, Map, N, Pub, Rep>] extends [never]
  ? unknown
  : Diagnose<T, Map, N, Pub, Rep>
type FastEntryMap<T> = [Extract<T[keyof T], StateRow<unknown, unknown>>] extends [never]
  ? Record<keyof T, void>
  : EntryMap<T>
export type Valid<T> = [
  Extract<T[keyof T], ((...args: never[]) => unknown) | readonly unknown[]>,
] extends [never]
  ? Normal<T> extends infer N
    ? ValidWith<T, FastEntryMap<T>, N, PublicMap<T>, Replies<N>["_tag"]>
    : never
  : InvalidRows<T>
export type WithShapes<T, N = Normal<T>> = [NeedsNormal<T>] extends [never]
  ? T
  : {
      [F in keyof T]: T[F] extends StateRow<infer Fields, infer Input>
        ? N[F & keyof N] & StateRow<Fields, Input>
        : N[F & keyof N]
    }
type InferredFrom<
  T,
  I,
  P extends string,
  S extends Tagged,
  N,
  Out extends Tagged = Replies<N>,
  Dec = AllDecisions<N, true>,
> = Machine<
  S,
  Public<T> | Out,
  Outputs<Dec>,
  [Extract<CellValues<N>, { readonly kind: "when" }>] extends [never] ? Reasons<Dec> : Refusals<N>,
  WithShapes<T, N>,
  I,
  P | Out["_tag"]
>
export type Inferred<T, I, P extends string = never, S extends Tagged = States<T>> = InferredFrom<
  T,
  I,
  P,
  S,
  Normal<T>
>
export type Start<T> = Input<States<T>>
export type EventNames<T> = PublicKeys<T[keyof T]>

// An explicit contract describes stored states. Use the same entry and activity checks
// as inferred rows, substituting schema inputs only on the way into a state.
export type Entries<T, S extends Tagged> = S extends Tagged
  ? S["_tag"] extends keyof T
    ? [Incoming<T[S["_tag"]]>] extends [never]
      ? S
      : { readonly _tag: S["_tag"] } & Incoming<T[S["_tag"]]>
    : S
  : never
type Matches<Row, S extends Tagged> =
  Row extends StateRow<infer Fields, unknown>
    ? [Fields] extends [Untagged<S>]
      ? [Untagged<S>] extends [Fields]
        ? unknown
        : never
      : never
    : unknown
export type Exact<
  T,
  S extends Tagged,
  E extends Tagged,
  O,
  R,
  N = Normal<T>,
  Map = ExplicitMap<T, S>,
> = {
  [F in keyof T]: F extends S["_tag"] & keyof N
    ? string extends keyof T[F]
      ? unknown
      : Variant<S, F> extends infer From extends Tagged
        ? Matches<T[F], From> & {
            [J in keyof N[F] & string]?: N[F][J] extends Declaration
              ? CheckDeclaration<T, Map, F, J, N[F][J], From, O, R>
              : J extends E["_tag"]
                ? ChoiceOk<Map, F, From, Variant<E, J>, O, R, Exclude<N[F][J], undefined>> extends true
                  ? unknown
                  : Explain<T, F, J, N[F][J], From>
                : Problem<`Unknown event at ${F}.${J}`>
          }
        : never
    : never
}
