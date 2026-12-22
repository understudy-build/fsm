import type { StateRow } from "./author.js"
import type { Behaves, DataOk, Emission, IsAny, Keys, One } from "./edge.js"
import type { Args, Event, Named, Problem, Single, Snapshot, Variant } from "./model.js"

// A direct transition stores the data it receives, so that data follows the rule for a mapper's result.

type Extra<D, V> = Exclude<Keys<V>, Keys<D>>
type Label<K> = K extends string | number ? `"${K}"` : "with a symbol key"
/** Reject fields that D does not declare. Any other mistake keeps its ordinary error. */
export type CheckFields<D, V> =
  IsAny<V> extends true
    ? unknown
    : [V] extends [D]
      ? DataOk<D, V> extends true
        ? unknown
        : [Extra<D, V>] extends [never]
          ? Problem<"Fields of different union members">
          : Problem<`Unknown field ${Label<Extra<D, V>>}`>
      : unknown

// Infer the argument's own type from the first branch, then check it against D. A literal
// argument keeps the completions and the nested checks of a parameter declared as D.
export type Capture<D, V> = [V] extends [never] ? V : D
/** D without any other field, on a variable as on a literal. */
export type Exactly<D, V> = [V] extends [never] ? V : D & CheckFields<D, V>
export type Payload<D, V> = undefined extends D ? [data?: Exactly<D, V>] : [data: Exactly<D, V>]

// Only a plain record can hold a field by mistake.
type Record<D> = D extends object
  ? D extends readonly unknown[]
    ? never
    : Behaves<D> extends true
      ? never
      : D
  : never
// The input of a row with a schema, whose validator decides what happens to unknown fields.
type Parsed<Row> = Row extends StateRow<unknown, infer I> ? I : never
/**
 * The data that edge C stores as it arrives, or never when a mapper or a schema decides. No mapper
 * returns an emission without outputs, so that type marks an edge written without one.
 */
export type Stores<T, C> =
  One<C> extends infer B
    ? B extends { readonly to: infer K; map: (...args: never[]) => infer D }
      ? unknown extends D
        ? never
        : D extends Emission<infer In, infer O>
          ? [O] extends [never]
            ? [K extends keyof T ? Parsed<T[K]> : never] extends [never]
              ? Record<In>
              : never
            : never
          : never
      : never
    : never
/** What a machine or an actor stores before its first event. */
export type Stored<Row, D, V> = [Parsed<Row>] extends [never] ? Exactly<D, V> : D
/** The mistake in state M, or in the state that function M returns, when an actor starts there. */
export type StartFault<S extends Snapshot, T, M> = M extends (...args: never[]) => infer R
  ? StartFault<S, T, R>
  : M extends { readonly state: infer K extends string; readonly data: infer V }
    ? Known<K extends keyof T ? CheckStart<T[K], Variant<S, K>["data"], V> : unknown>
    : never
type CheckStart<Row, D, V> = [Parsed<Row>] extends [never] ? CheckFields<D, V> : unknown
export type Known<X> = unknown extends X ? never : X
/**
 * The events that store their data directly, by the state that takes them. A message needs only
 * these names, so machines whose other edges differ still compare.
 */
export type Ways<T> = {
  [F in keyof T as [StoredNames<T, T[F]>] extends [never] ? never : F]: StoredNames<T, T[F]>
}
type StoredNames<T, R> = {
  [K in keyof R & string]: R[K] extends { readonly spec: { readonly done: infer D } }
    ? [Stores<T, D>] extends [never]
      ? never
      : `${K}.done`
    : [Stores<T, R[K]>] extends [never]
      ? never
      : K
}[keyof R & string]
type Fault<Names, E extends Event, M> = M extends {
  readonly type: infer K extends string
  readonly data: infer V
}
  ? K extends Names
    ? Known<CheckFields<Named<E, K>["data"], V>>
    : never
  : never
/** Check a whole message M, sent to a state that takes Names directly. */
export type CheckMessage<Names, E extends Event, M> = [Fault<Names, E, M>] extends [never]
  ? unknown
  : { readonly data: Fault<Names, E, M> }

/** Deliver event E over edge C, passing its data. The same types always give the same send. */
export type Send<T, C, E extends Event, A> = [Stores<T, C>] extends [never]
  ? (...args: Args<E>) => A
  : <Data>(...args: Payload<E["data"], Data>) => A

/** Name one event and pass its data, or pass a whole message whose type is known only at run time. */
export type Deliver<E extends Event, in out W, out A> = {
  <const K extends E["type"], Data>(
    event: K & Single<K>,
    ...data: K extends W[keyof W] ? Payload<Named<E, K>["data"], Data> : Args<Named<E, K>>
  ): A
  <const M>(message: Capture<E & CheckMessage<W[keyof W], E, M>, M>): A
}
