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
  Scheduled,
  Timer,
  Declaration,
  Names,
} from "./activity.js"
import type { Stream } from "./watch.js"
import {
  shape,
  to,
  type BareData,
  type ChoiceOk,
  type Destinations,
  type Outputs,
  type Reasons,
  type Route,
} from "./edge.js"
import type { Child, ChildNames, DeclarationOf, Join, Results } from "./child.js"
import type { Machine } from "./machine.js"
import {
  invalid,
  fields,
  type Single,
  type Tagged,
  type Input,
  type StateOf,
  type Untagged,
  type Variant,
} from "./model.js"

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
export function value<V extends string | number | boolean | bigint | null>(): State<
  ValueField<V>,
  never,
  true
>
export function value(): unknown {
  return row({
    pick(input) {
      if (!Object.hasOwn(input, "value")) invalid("Expected value")
      return { value: (input as Tagged & { value: unknown }).value }
    },
    result: (value) => ({ value }),
  })
}

type Project = (input: Tagged) => Record<string, unknown>
export type Shape = {
  pick?: Project | undefined
  result?: (value: unknown) => object
  project?: Project | undefined
  parse?: (fields: object, previous?: Tagged) => object
}
export type StateRow<S, I = never, P extends boolean = true> = {
  readonly [shape]: { fields: S; input: I; passthrough: P }
}
type MissingKeys<S, K extends PropertyKey> = S extends object ? Exclude<keyof S, K> : never
type PickMissing<S, K> = K extends readonly string[] ? MissingKeys<S, K[number]> : never
type HasOpenTuple<K> = K extends readonly string[] ? (number extends K["length"] ? true : never) : never
type ExactPickTuple<K extends readonly string[]> = [HasOpenTuple<K>] extends [never]
  ? { readonly [I in keyof K]: I extends `${number}` ? Single<K[I]> : K[I] }
  : { readonly exactTupleRequired: true }
export type State<S, I = never, P extends boolean = true> = {
  <const R extends Local<S>>(row: R): R & StateRow<S, I, P>
  readonly to: <const K extends string, const D>(
    target: K,
    map: (state: S) => D,
  ) => Route<S, unknown, K, D>
} & ([I] extends [never]
  ? P extends false
    ? {
        readonly pick: <const K extends readonly (keyof S & string)[]>(
          keys: K &
            ExactPickTuple<K> &
            ([PickMissing<S, K>] extends [never]
              ? unknown
              : { readonly missingKeys: PickMissing<S, K> }),
        ) => State<S, never, true>
      }
    : {}
  : {})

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
function pickKeys(keys: readonly string[]): Project {
  const list = [...keys]
  return (input) => {
    const source = fields(input)
    const out: Record<string, unknown> = Object.create(null)
    for (const key of list) if (Object.hasOwn(source, key)) out[key] = source[key]
    return out
  }
}
/** Declare state fields for mapped transitions. Call .pick(keys) or pass a projector for bare event passthrough. */
export function state<S extends object>(
  ...args: [InvalidFields<S>] extends [never] ? [] : [never]
): State<S, never, false>
export function state<S extends object>(
  project: ((input: S) => S) & ([InvalidFields<S>] extends [never] ? unknown : never),
): State<S, S, true>
export function state(project?: Project): unknown {
  const builder = row({ project }) as Record<string, unknown>
  return project
    ? builder
    : Object.assign(builder, { pick: (keys: readonly string[]) => row({ pick: pickKeys(keys) }) })
}

export function row(fields: Shape): unknown {
  return Object.assign((row: object) => ({ ...row, [shape]: fields }), { to })
}

export type Definition = Record<string, object>
type Fields<R> = R extends StateRow<infer S, unknown, boolean> ? S : void
type Incoming<R> = R extends StateRow<unknown, infer I, boolean> ? I : never
type InputOf<R> = R extends StateRow<infer S, infer I, true> ? ([I] extends [never] ? S : I) : never
type StateAt<R, F extends string> = { readonly _tag: F } & (R extends StateRow<
  infer S,
  unknown,
  boolean
>
  ? Readonly<S>
  : unknown)
type States<T> = { [K in keyof T & string]: StateAt<T[K], K> }[keyof T & string]
export type Fallbacks<T, S = States<T>> = Record<
  string,
  Handler<S> | readonly Handler<S>[] | Scheduled<S> | Child<unknown, unknown, S> | Join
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

// Only a single bare success with a picker/value marker can supply its result directly.
// Projectors and schemas still receive the latest source state on all private outcomes.
type Direct<T, J> = J extends { done: infer K extends keyof T & string }
  ? T[K] extends StateRow<unknown, never, true>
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
type Cell<T, C> = C extends { readonly to: string | null }
  ? C
  : C extends string
    ? C extends keyof T
      ? InputOf<T[C]> extends infer In
        ? [In] extends [never]
          ? C
          : Route<unknown, In, C, In>
        : never
      : C
    : C extends Declaration
      ? C extends Request<infer S, infer V, infer J, infer P>
        ? Value<T, J, V> extends infer Val
          ? Request<S, Reply<T, J, Val>, Routes<T, J, Val>, P>
          : never
        : C extends Stream<infer S, infer V, infer J>
          ? Stream<S, V, Routes<T, J, V>>
          : C extends Rule<infer D, infer S>
            ? Rule<Edge<T, D, true>, S>
            : C extends Timer<infer D, infer S>
              ? Timer<Edge<T, D, true>, S>
              : C
      : Edge<T, C>
type NeedsNormal<T> =
  | Extract<T[keyof T], StateRow<unknown, unknown, true>>
  | Extract<CellValues<T>, { readonly kind: "task" }>
type NormalRow<T, R> = [
  Extract<
    R[keyof R & string],
    string | readonly unknown[] | { readonly kind: "task" | "watch" | "when" | "timer" }
  >,
] extends [never]
  ? R
  : { [J in keyof R & string]: Cell<T, R[J]> }
type Normal<T> = [NeedsNormal<T>] extends [never] ? T : { [F in keyof T]: NormalRow<T, T[F]> }
export type Outcomes<T> = [Extract<CellValues<T>, Declaration>] extends [never]
  ? never
  : Normal<T> extends infer N
    ? { [F in keyof N]: RowReplies<N[F]> }[keyof N]
    : never
// Every mapper reads the stored output of its source and supplies the input of its destination.
type EntryFields<R> = [Incoming<R>] extends [never] ? Fields<R> : Incoming<R>
type OwnerOf<T, K extends string, Kind extends string> = {
  [F in keyof T]: K extends keyof T[F] ? (T[F][K] extends { readonly kind: Kind } ? F : never) : never
}[keyof T]
type UniqueKind<Kind extends string> = Kind extends "task" | "watch" ? "task" | "watch" : Kind
type CheckUnique<T, F extends keyof T, K extends string, C extends Declaration> =
  C extends Rule<unknown>
    ? unknown
    : [Exclude<OwnerOf<T, K, UniqueKind<C["kind"]>>, F>] extends [never]
      ? unknown
      : Shared<T, F, K, UniqueKind<C["kind"]>> extends true
        ? unknown
        : Problem<"Duplicate activity name">
// Automatic rules belong to a row. A running activity name identifies one owner.
type CheckName<T, F extends keyof T, K extends string, C extends Declaration> =
  ProviderOf<C> extends { release: unknown }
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
// Only a projector or schema can select fields from a child or join.
type DestinationOk<T, Map, K, Data> = K extends keyof T & keyof Map
  ? [Incoming<T[K]>] extends [never]
    ? BareData<Map[K]>
    : [Data] extends [Incoming<T[K]>]
      ? true
      : false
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
> = C extends Child
  ? CheckUnique<T, F, K, C> & CheckChild<T, Map, F, From, K, C, O, R>
  : C extends Join
    ? CheckUnique<T, F, K, C> & CheckJoin<T, Map, K, C>
    : CheckName<T, F, K, C> & CheckActivity<Map, F, From, C, O, R>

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
  F extends string,
  J extends string,
  C,
  Missing = Exclude<Destinations<C, never>, keyof T>,
> = [Missing] extends [never]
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
    F in keyof T as T[F] extends undefined | ((...args: never[]) => unknown) | readonly unknown[]
      ? F
      : never
  ]: Problem<"Expected an event table">
}
type ValidWith<T, Map, N, Pub, Rep extends string> = [TableInvalid<T, Map, N, Pub, Rep>] extends [never]
  ? unknown
  : Diagnose<T, Map, N, Pub, Rep>
type FastEntryMap<T> = [Extract<T[keyof T], StateRow<unknown, unknown, boolean>>] extends [never]
  ? Record<keyof T, void>
  : EntryMap<T>
export type Valid<T> = [
  Extract<T[keyof T], ((...args: never[]) => unknown) | readonly unknown[]>,
] extends [never]
  ? Normal<T> extends infer N
    ? ValidWith<T, FastEntryMap<T>, N, PublicMap<T>, Replies<N>["_tag"]>
    : never
  : InvalidRows<T>
type WithShapes<T, N> = [NeedsNormal<T>] extends [never]
  ? T
  : {
      [F in keyof T]: T[F] extends StateRow<infer Fields, infer Input, infer P>
        ? N[F & keyof N] & StateRow<Fields, Input, P>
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
  Row extends StateRow<infer Fields, unknown, boolean>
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
          [J in keyof N[F] & string]?: N[F][J] extends Declaration
            ? CheckDeclaration<T, Map, F, J, N[F][J], Variant<S, F>, O, R>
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
                : Explain<T, F, J, N[F][J]>
              : Problem<`Unknown event at ${F}.${J}`>
        }
    : never
}
