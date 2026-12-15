import type { Rule } from "./automatic.js"
import type { Shared } from "./hierarchy.js"
import type {
  AllDecisions,
  CellValues,
  Refusals,
  Replies,
  RowReplies,
  CheckActivity,
  Handler,
  Local,
  Provider,
  ProviderOf,
  Request,
  RowEventKeys,
  Timer,
  Declaration,
  Keys,
  Names,
} from "./activity.js"
import {
  shape,
  to,
  type BareData,
  type ChoiceOk,
  type Outputs,
  type Reasons,
  type Route,
} from "./edge.js"
import type { Child, ChildNames, DeclarationOf, Join, Results } from "./child.js"
import type { Machine } from "./machine.js"
import type { Tagged, Input, StateOf, Untagged, Variant } from "./model.js"

type Problem<M extends string> = { readonly [K in M]: never }
declare const scalar: unique symbol
export type ValueField<V> = { readonly value: V; readonly [scalar]?: true }
export type Scalar<T> = typeof scalar extends keyof T
  ? T extends ValueField<infer V>
    ? V
    : never
  : never
export type Unwrap<T> = typeof scalar extends keyof T ? Scalar<T> : T

/** Use one primitive argument at the action boundary. The wire record still has a named value. */
export function value<V extends string | number | boolean | null>(): State<ValueField<V>>
export function value(): unknown {
  return row({ result: (value) => ({ value }) })
}

type Project = (input: Tagged) => Record<string, unknown>
export type Shape = {
  result?: (value: unknown) => object
  project?: Project | undefined
  parse?: (fields: object, previous?: Tagged) => object
}
export type StateRow<S, I = never> = { readonly [shape]: { fields: S; input: I } }
export type State<S, I = never> = {
  <const R extends Local<S>>(row: R): R & StateRow<S, I>
  readonly to: <const K extends string, const D>(
    target: K,
    map: (state: S) => D,
  ) => Route<S, unknown, K, D>
}

type InvalidFields<S> = S extends object
  ? "_tag" extends keyof S
    ? S
    : S extends readonly unknown[] | ((...args: never[]) => unknown)
      ? S
      : never
  : never
/** Bare entries copy trusted fields. Use a projector to select a subset at runtime. */
export function state<S extends object>(
  ...args: [InvalidFields<S>] extends [never] ? [] : [never]
): State<S>
export function state<S extends object>(
  project: ((input: S) => S) & ([InvalidFields<S>] extends [never] ? unknown : never),
): State<S, S>
export function state(project?: Project): unknown {
  return row({ project })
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
  Handler<S> | readonly Handler<S>[] | Child | Join
>
type EventData<T, C> = C extends string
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
      ? [Incoming<T[C]>] extends [never]
        ? C
        : Route<Incoming<T[C]>, unknown, C, Incoming<T[C]>>
      : [InputOf<T[C]>] extends [never]
        ? C
        : Route<unknown, InputOf<T[C]>, C, InputOf<T[C]>>
    : C
  : C extends readonly unknown[]
    ? { [K in keyof C]: Edge<T, C[K], Private> }
    : C

// Only a single bare success can supply its result directly. Projectors and
// schemas still receive the latest source state on all private outcomes.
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
      : K extends "fail"
        ? Edge<T, J[K], true>
        : J[K]
} & (J extends Provider<infer P> ? Provider<P> : {})
type Cell<T, C> = C extends string
  ? C extends keyof T
    ? [InputOf<T[C]>] extends [never]
      ? C
      : Route<unknown, InputOf<T[C]>, C, InputOf<T[C]>>
    : C
  : C extends { readonly to: string | null }
    ? C
    : C extends { readonly kind: "task" }
      ? C extends Request<infer S, infer V, infer J>
        ? Value<T, J, V> extends infer Val
          ? Request<S, Reply<T, J, Val>, Routes<T, J, Val>>
          : never
        : C
      : C extends { readonly kind: "when" }
        ? C extends Rule<infer D, infer S>
          ? Rule<Edge<T, D, true>, S>
          : C
        : C extends { readonly kind: "timer" }
          ? C extends Timer<infer D, infer S>
            ? Timer<Edge<T, D, true>, S>
            : C
          : Edge<T, C>
type Normal<T> = {
  [F in keyof T]: { [J in keyof T[F] & string]: Cell<T, T[F][J]> }
}
type OutcomeStates<T> = [Extract<CellValues<T>, Declaration>] extends [never] ? never : keyof T
export type Outcomes<T> = {
  [F in OutcomeStates<T>]: RowReplies<Normal<T>[F]>
}[OutcomeStates<T>]
type Targets<C> = C extends string
  ? C
  : C extends { to: infer K extends string }
    ? K
    : C extends readonly (infer B)[]
      ? Targets<B>
      : never
// Every mapper reads the stored output of its source and supplies the input of its destination.
type EntryFields<R> = [Incoming<R>] extends [never] ? Fields<R> : Incoming<R>
type OtherNames<T, Except, Kind extends string> = {
  [F in Exclude<keyof T, Except>]: Keys<T[F], Kind>
}[Exclude<keyof T, Except>]
type CheckUnique<T, F extends keyof T, K, C extends Declaration> =
  C extends Rule<unknown>
    ? unknown
    : K extends OtherNames<T, F, C["kind"]>
      ? Shared<T, F, K> extends true
        ? unknown
        : Problem<"Duplicate activity name">
      : unknown
// Automatic rules belong to a row. A running activity name identifies one owner.
type CheckName<T, F extends keyof T, K, C extends Declaration> =
  ProviderOf<C> extends { release: unknown }
    ? `${K & string}.release` extends Names<T>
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
// Only a projector or schema can select fields from a child or join.
type DestinationOk<T, Map, K, Data> = K extends keyof T & keyof Map
  ? [Incoming<T[K]>] extends [never]
    ? BareData<Map[K]>
    : [Data] extends [Incoming<T[K]>]
      ? true
      : false
  : false
type Destination<T, Map, K, Data> = DestinationOk<T, Map, K, Data> extends true ? K : never
type CheckChild<T, Map, N, C> =
  C extends Child<infer M, infer D>
    ? [DeclarationOf<T, N>] extends [C]
      ? [
          {
            [K in keyof D]: DestinationOk<T, Map, D[K], UntaggedEach<Extract<StateOf<M>, { _tag: K }>>>
          }[keyof D],
        ] extends [true]
        ? unknown
        : {
            readonly done: {
              [K in keyof D]: Destination<T, Map, D[K], UntaggedEach<Extract<StateOf<M>, { _tag: K }>>>
            }
          }
      : Problem<"Conflicting child declaration">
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
      ? C extends Child
        ? unknown extends CheckChild<T, Map, K, C>
          ? true
          : false
        : C extends Join
          ? unknown extends CheckJoin<T, Map, K, C>
            ? true
            : false
          : unknown extends CheckName<T, F, K, C>
            ? unknown extends CheckActivity<Map, F, From, C, Tagged, unknown>
              ? true
              : false
            : false
      : K extends keyof Pub
        ? ChoiceOk<Map, F, From, Pub[K], Tagged, unknown, C>
        : false
type RowInvalid<
  T,
  Map,
  N,
  Pub,
  Rep extends string,
  F extends keyof T & keyof N & string,
  From extends Tagged = StateAt<T[F], F>,
> = {
  [J in keyof N[F] & string]: CellOk<T, Map, Pub, Rep, F, J, N[F][J], From> extends true ? never : J
}[keyof N[F] & string]
type TableInvalid<T, Map, N, Pub, Rep extends string> = {
  [F in keyof T & keyof N & string]: RowInvalid<T, Map, N, Pub, Rep, F>
}[keyof T & keyof N & string]
type Explain<T, F extends string, J extends string, C, Missing = Exclude<Targets<C>, keyof T>> = [
  Missing,
] extends [never]
  ? Problem<`Check input and destination fields at ${F}.${J}`>
  : Problem<`Unknown destination "${Missing & string}" at ${F}.${J}`>
type Diagnose<T, Map, N, Pub, Rep extends string> = {
  [F in keyof T & keyof N & string]: {
    [J in keyof N[F] & string]: CellOk<T, Map, Pub, Rep, F, J, N[F][J], StateAt<T[F], F>> extends true
      ? unknown
      : Explain<T, F, J, N[F][J]>
  }
}
export type InvalidRows<T> = {
  [
    F in keyof T as T[F] extends ((...args: never[]) => unknown) | readonly unknown[] ? F : never
  ]: Problem<"Expected an event table">
}
type ValidWith<T, Map, N, Pub, Rep extends string> = [TableInvalid<T, Map, N, Pub, Rep>] extends [never]
  ? unknown
  : Diagnose<T, Map, N, Pub, Rep>
export type Valid<T> = [
  Extract<T[keyof T], ((...args: never[]) => unknown) | readonly unknown[]>,
] extends [never]
  ? Normal<T> extends infer N
    ? ValidWith<T, EntryMap<T>, N, PublicMap<T>, Replies<N>["_tag"]>
    : never
  : InvalidRows<T>
type WithShapes<T, N> = {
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
      : Matches<T[F], Variant<S, F>> & {
          [J in keyof N[F] & string]?: N[F][J] extends string
            ? J extends E["_tag"]
              ? ChoiceOk<Map, F, Variant<S, F>, Variant<E, J>, O, R, N[F][J]> extends true
                ? unknown
                : never
              : never
            : N[F][J] extends Child
              ? CheckChild<T, Map, J, N[F][J]>
              : N[F][J] extends Join
                ? CheckJoin<T, Map, J, N[F][J]>
                : N[F][J] extends Declaration
                  ? CheckName<T, F, J, N[F][J]> & CheckActivity<Map, F, Variant<S, F>, N[F][J], O, R>
                  : J extends E["_tag"]
                    ? ChoiceOk<
                        Map,
                        F,
                        Variant<S, F>,
                        Variant<E, J>,
                        O,
                        R,
                        Exclude<N[F][J], undefined>
                      > extends true
                      ? unknown
                      : never
                    : never
        }
    : never
}
