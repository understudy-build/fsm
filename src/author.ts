import type { Rule } from "./automatic.js"
import type { Shared } from "./hierarchy.js"
import type {
  Rows,
  Refusals,
  Replies,
  CheckActivity,
  Events,
  Handler,
  Local,
  Request,
  Provider,
  ProviderOf,
  Timer,
  Declaration,
  Names,
} from "./activity.js"
import {
  shape,
  to,
  type Check,
  type ChoiceOf,
  type Decisions,
  type Outputs,
  type Route,
} from "./edge.js"
import type { Child, ChildNames, DeclarationOf, Join, Results } from "./child.js"
import type { Machine } from "./machine.js"
import type { Tagged, Bare, Input, Cases, StateOf, Untagged, Variant } from "./model.js"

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
type States<T> = Cases<{ [K in keyof T]: Fields<T[K]> }>
export type Fallbacks<T, S = States<T>> = Record<
  string,
  Handler<S> | readonly Handler<S>[] | Child | Join
>
type EventData<T, C> = C extends readonly (infer B)[]
  ? EventData<T, B>
  : C extends keyof T & string
    ? InputOf<T[C]>
    : C extends Route<infer _S, infer E, infer _K, infer _D>
      ? E extends object
        ? E
        : never
      : never
type Site<T, R, J> = R extends unknown ? (J extends keyof R ? EventData<T, R[J]> : never) : never
type Payload<E> = [E] extends [never] ? void : E
type PublicKeys<R> = R extends unknown ? keyof Events<R> & string : never
type Public<T, R = T[keyof T]> = Cases<{ [K in PublicKeys<R>]: Payload<Site<T, R, K>> }>

type Edge<T, C, Private extends boolean = false> = C extends readonly unknown[]
  ? { [K in keyof C]: Edge<T, C[K], Private> }
  : C extends keyof T & string
    ? Private extends true
      ? [Incoming<T[C]>] extends [never]
        ? C
        : Route<Incoming<T[C]>, unknown, C, Incoming<T[C]>>
      : [InputOf<T[C]>] extends [never]
        ? C
        : Route<unknown, InputOf<T[C]>, C, InputOf<T[C]>>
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
type Cell<T, C> =
  C extends Request<infer S, infer V, infer J>
    ? Request<S, Reply<T, J, Value<T, J, V>>, Routes<T, J, Value<T, J, V>>>
    : C extends Rule<infer D, infer S>
      ? Rule<Edge<T, D, true>, S>
      : C extends Timer<infer D, infer S>
        ? Timer<Edge<T, D, true>, S>
        : Edge<T, C>
type Normal<T> = {
  [F in keyof T]: { [J in keyof T[F] & string]: Cell<T, T[F][J]> }
}
export type Outcomes<T> = Replies<Normal<T>>
type Targets<C> = C extends readonly (infer B)[]
  ? Targets<B>
  : C extends string
    ? C
    : C extends { to: infer K extends string }
      ? K
      : never
// Every mapper reads the stored output of its source and supplies the input of its destination.
type EntryFields<R> = [Incoming<R>] extends [never] ? Fields<R> : Incoming<R>
type Neighbors<T, F extends keyof T, R> = Cases<{
  [K in F | (Targets<R[keyof R]> & keyof T)]: EntryFields<T[K]>
}>
type Source<T, F extends keyof T & string> = States<Pick<T, F>>
type Release<T, K, C> =
  ProviderOf<C> extends { release: unknown }
    ? `${K & string}.release` extends Names<T>
      ? Problem<"Release name already taken">
      : unknown
    : unknown
// Automatic rules belong to a row. A running activity name identifies one owner.
type CheckName<T, F extends keyof T, K, C extends Declaration> = Release<T, K, C> &
  (C extends Rule<unknown>
    ? unknown
    : K extends Names<Omit<T, F>, C["kind"]>
      ? Shared<T, F, K> extends true
        ? unknown
        : Problem<"Duplicate activity name">
      : unknown)
type Validate<T, F extends keyof T & string, K, C, S extends Tagged> = C extends Declaration
  ? CheckName<T, F, K, C> & CheckActivity<S, Source<T, F>, C, Tagged, unknown>
  : K extends string
    ? C extends ChoiceOf<S, Source<T, F>, Variant<Public<T>, K>, Tagged, unknown>
      ? Check<S, C, F>
      : never
    : never
// Only a projector or schema can select fields from a child or join.
type Destination<T, S extends Tagged, K, Fields> = K extends keyof T
  ? [Incoming<T[K]>] extends [never]
    ? K & Bare<S>
    : [Fields] extends [Incoming<T[K]>]
      ? K
      : never
  : never
type CheckChild<T, N, C, S extends Tagged = States<T>> =
  C extends Child<infer M, infer D>
    ? [DeclarationOf<T, N>] extends [C]
      ? {
          readonly done: {
            [K in keyof D]: Destination<T, S, D[K], Untagged<Extract<StateOf<M>, { _tag: K }>>>
          }
        }
      : Problem<"Conflicting child declaration">
    : never
// A name has one owner. Reusing the same join across group rows is valid.
type CheckJoin<T, N, C, S extends Tagged = States<T>> =
  C extends Join<infer P, infer D>
    ? [keyof P & ChildNames<T, N>, N & Names<T>, DeclarationOf<T, N, Join>] extends [never, never, C]
      ? { readonly done: Destination<T, S, D, Results<P>> }
      : Problem<"Conflicting child declaration">
    : never
type ValidCell<T, F extends keyof T & string, K, C, S extends Tagged> = K extends Replies<
  Normal<T>
>["_tag"]
  ? Problem<`Private outcome "${K}" cannot be an event`>
  : C extends Child
    ? CheckChild<T, K, C>
    : C extends Join
      ? CheckJoin<T, K, C>
      : Validate<T, F, K, C, S>
type Expected<T, N = Normal<T>, R = Rows<Normal<T>>> = {
  [F in keyof T & keyof N & keyof R & string]: {
    [J in keyof N[F]]: ValidCell<T, F, J, N[F][J], Neighbors<T, F, R[F]>>
  }
}
type Explain<T, F extends string, J extends string, C, Missing = Exclude<Targets<C>, keyof T>> = [
  Missing,
] extends [never]
  ? Problem<`Check input and destination fields at ${F}.${J}`>
  : Problem<`Unknown destination "${Missing & string}" at ${F}.${J}`>
type Diagnose<T, N = Normal<T>, E = Expected<T>> = {
  [F in keyof T & keyof N & keyof E & string]: {
    [J in keyof N[F] & keyof E[F] & string]: N[F][J] extends E[F][J]
      ? unknown
      : Explain<T, F, J, N[F][J]>
  }
}
export type InvalidRows<T> = {
  [
    F in keyof T as T[F] extends ((...args: never[]) => unknown) | readonly unknown[] ? F : never
  ]: Problem<"Expected an event table">
}
export type Valid<T> = keyof InvalidRows<T> extends never
  ? Normal<T> extends Expected<T>
    ? unknown
    : Diagnose<T>
  : InvalidRows<T>
export type Inferred<T, I, P extends string = never, S extends Tagged = States<T>> = Machine<
  S,
  Public<T> | Outcomes<T>,
  Outputs<Decisions<Rows<Normal<T>>>>,
  Refusals<Normal<T>>,
  {
    [F in keyof T]: Normal<T>[F] &
      (T[F] extends StateRow<infer Fields, infer Input> ? StateRow<Fields, Input> : {})
  },
  I,
  P | Outcomes<T>["_tag"]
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
  D extends Tagged = Entries<T, S>,
> = {
  [F in keyof T]: F extends S["_tag"] & keyof N
    ? string extends keyof T[F]
      ? unknown
      : Matches<T[F], Variant<S, F>> & {
          [J in keyof N[F]]?: N[F][J] extends Child
            ? CheckChild<T, J, N[F][J], S>
            : N[F][J] extends Join
              ? CheckJoin<T, J, N[F][J], S>
              : N[F][J] extends Declaration
                ? CheckName<T, F, J, N[F][J]> & CheckActivity<D, Variant<S, F>, N[F][J], O, R>
                : J extends E["_tag"]
                  ? N[F][J] extends ChoiceOf<D, Variant<S, F>, Variant<E, J>, O, R> | undefined
                    ? Check<D, N[F][J], F>
                    : never
                  : never
        }
    : never
}
