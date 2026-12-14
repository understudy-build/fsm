import type {
  Rows,
  Replies,
  CheckActivity,
  Events,
  Handler,
  Local,
  Request,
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
  type Reasons,
  type Route,
} from "./edge.js"
import type { Child, ChildNames, DeclarationOf, Join, Results } from "./child.js"
import type { Machine } from "./machine.js"
import type { Tagged, Bare, Input, Cases, StateOf, Untagged, Variant } from "./model.js"

type Problem<M extends string> = { readonly [K in M]: never }
type Project = (input: Tagged) => Record<string, unknown>
export type Shape = {
  project?: Project | undefined
  parse?: (fields: object) => object
}
export type StateRow<S, I = never> = { readonly [shape]: { fields: S; input: I } }
export type State<S, I = never> = {
  <const R extends Local<S>>(row: R): R & StateRow<S, I>
  readonly to: <const K extends string, const D>(
    target: K,
    map: (state: S) => D,
  ) => Route<S, unknown, K, D>
}

/** Use ordinary TypeScript fields. A projector explicitly opts into bare transitions with data. */
export function state<S extends object>(...args: "_tag" extends keyof S ? [never] : []): State<S>
export function state<S extends object>(
  project: ((input: S) => S) & ("_tag" extends keyof S ? never : unknown),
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
type States<T> = Cases<{ [K in keyof T]: Fields<T[K]> }>
export type Fallbacks<T, S = States<T>> = Record<
  string,
  Handler<S> | readonly Handler<S>[] | Child | Join
>
type EventData<T, C> = C extends readonly (infer B)[]
  ? EventData<T, B>
  : C extends keyof T & string
    ? Incoming<T[C]>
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
    ? [Incoming<T[C]>] extends [never]
      ? C
      : Private extends true
        ? Route<Incoming<T[C]>, unknown, C, Incoming<T[C]>>
        : Route<unknown, Incoming<T[C]>, C, Incoming<T[C]>>
    : C
type Routes<T, J> = {
  [K in keyof J]: K extends "match"
    ? { [L in keyof J[K]]: Edge<T, J[K][L], true> }
    : K extends "done" | "fail"
      ? Edge<T, J[K], true>
      : J[K]
}
type Cell<T, C> =
  C extends Request<infer S, infer V, infer J>
    ? Request<S, V, Routes<T, J>>
    : C extends Timer<infer D, infer S>
      ? Timer<Edge<T, D, true>, S>
      : Edge<T, C>
type Normal<T> = {
  [F in keyof T]: { [J in keyof T[F] & string]: Cell<T, T[F][J]> }
}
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
type Validate<T, F extends keyof T & string, K, C, S extends Tagged> = C extends Declaration
  ? CheckActivity<S, Source<T, F>, C, Tagged, unknown>
  : K extends string
    ? C extends ChoiceOf<S, Source<T, F>, Variant<Public<T>, K>, Tagged, unknown>
      ? Check<S, C, F>
      : never
    : never
// Only a projector can carry fields through a bare destination.
type Destination<T, S extends Tagged, K, Fields> = K extends keyof T
  ? [Incoming<T[K]>] extends [never]
    ? K & Bare<S>
    : [Fields] extends [Incoming<T[K]>]
      ? K
      : never
  : never
type CheckChild<T, N, M, D, S extends Tagged = States<T>> = [DeclarationOf<T, N>] extends [Child<M, D>]
  ? {
      readonly done: {
        [K in keyof D]: Destination<T, S, D[K], Untagged<Extract<StateOf<M>, { _tag: K }>>>
      }
    }
  : Problem<"Conflicting child declaration">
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
  : C extends Child<infer M, infer D>
    ? CheckChild<T, K, M, D>
    : C extends Join
      ? CheckJoin<T, K, C>
      : C extends Declaration
        ? K extends Names<Omit<Normal<T>, F>, C["kind"]>
          ? Problem<"Duplicate activity name">
          : Validate<T, F, K, C, S>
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
export type Inferred<T, I, P extends string = never> = Machine<
  States<T>,
  Public<T> | Replies<Normal<T>>,
  Outputs<Decisions<Rows<Normal<T>>>>,
  Reasons<Decisions<Rows<Normal<T>>>>,
  Normal<T>,
  I,
  P | Replies<Normal<T>>["_tag"]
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
          [J in keyof N[F]]?: N[F][J] extends Child<infer M, infer Done>
            ? CheckChild<T, J, M, Done, S>
            : N[F][J] extends Join
              ? CheckJoin<T, J, N[F][J], S>
              : N[F][J] extends Declaration
                ? J extends Names<Omit<N, F>, N[F][J]["kind"]>
                  ? never
                  : CheckActivity<D, Variant<S, F>, N[F][J], O, R>
                : J extends E["_tag"]
                  ? N[F][J] extends ChoiceOf<D, Variant<S, F>, Variant<E, J>, O, R> | undefined
                    ? Check<D, N[F][J], F>
                    : never
                  : never
        }
    : never
}
