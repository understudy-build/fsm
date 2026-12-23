import type { StateRow } from "./author.js"
import type { Behaves, DataOk, Emission, Keys, One } from "./edge.js"
import type {
  Args,
  Event,
  Fits,
  Holds,
  IsKnown,
  IsNever,
  Named,
  Problem,
  Single,
  Snapshot,
  Variant,
} from "./model.js"

// A direct transition stores the data it receives, so that data follows the rule for a mapper's result.

type Extra<D, V> = Exclude<Keys<V>, Keys<D>>
type Label<K> = K extends string | number ? `"${K}"` : "with a symbol key"
/**
 * Reject fields that D does not declare. Any other mistake keeps its ordinary error, and so does a
 * value of an open type T, whose fields nobody knows.
 */
export type CheckFields<Site, D, V> =
  IsKnown<Site, V> extends true
    ? DataOk<Site, D, V> extends true
      ? unknown
      : Fits<Site, V, D> extends true
        ? [Extra<D, V>] extends [never]
          ? Problem<"Fields of different union members">
          : Problem<`Unknown field ${Label<Extra<D, V>>}`>
        : unknown
    : unknown

// Infer the argument's own type from the first branch, then check it against D. A literal
// argument keeps the completions and the nested checks of a parameter declared as D.
export type Capture<D, V> = [V] extends [never] ? V : D
/** D without any other field, on a variable as on a literal. */
export type Exactly<Site, D, V> = [V] extends [never] ? V : D & CheckFields<Site, D, V>
export type Payload<E extends Event, V> =
  Holds<E["type"], E["data"]> extends "some"
    ? [data: Exactly<E, E["data"], V>]
    : [data?: Exactly<E, E["data"], V>]

// Only a plain record can hold a field by mistake.
type Plain<Site, D> = D extends object
  ? D extends readonly unknown[]
    ? false
    : Behaves<Site, D> extends true
      ? false
      : true
  : false
// The input of a row with a schema, whose validator decides what happens to unknown fields.
type Parsed<Row> = Row extends StateRow<unknown, infer I> ? I : never
/**
 * Whether edge C stores its data as it arrives, and could store a field too many. A mapper or a schema
 * decides otherwise. No mapper returns an emission without outputs, so that type marks an edge
 * written without one.
 */
export type Stores<T, C> =
  One<C> extends infer B
    ? B extends { readonly to: infer K; map: (...args: never[]) => infer D }
      ? IsKnown<B, D> extends true
        ? D extends Emission<infer In, never>
          ? IsNever<B, K extends keyof T ? Parsed<T[K]> : never> extends true
            ? IsKnown<B, In> extends true
              ? true extends Plain<B, In>
                ? true
                : false
              : false
            : false
          : false
        : false
      : false
    : false
/** What a machine or an actor stores before its first event. */
export type Stored<Row, D, V> = IsNever<Row, Parsed<Row>> extends true ? Exactly<Row, D, V> : D
/** The mistake in state M, or in the state that function M returns, when an actor starts there. */
export type StartFault<S extends Snapshot, T, M> = M extends (...args: never[]) => infer R
  ? StartFault<S, T, R>
  : M extends { readonly state: infer K extends string; readonly data: infer V }
    ? Known<K extends keyof T ? CheckStart<T[K], Variant<S, K>["data"], V> : unknown>
    : never
type CheckStart<Row, D, V> = IsNever<Row, Parsed<Row>> extends true ? CheckFields<Row, D, V> : unknown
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
    ? true extends Stores<T, D>
      ? `${K}.done`
      : never
    : true extends Stores<T, R[K]>
      ? K
      : never
}[keyof R & string]
type Fault<Names, E extends Event, M> = M extends {
  readonly type: infer K extends string
  readonly data: infer V
}
  ? K extends Names
    ? Known<CheckFields<K, Named<E, K>["data"], V>>
    : never
  : never
/** Check a whole message M, sent to a state that takes Names directly. */
export type CheckMessage<Names, E extends Event, M, F = Fault<Names, E, M>> = [F] extends [never]
  ? unknown
  : { readonly data: F }

/** Deliver event E over edge C, passing its data. The same types always give the same send. */
export type Send<T, C, E extends Event, A> =
  true extends Stores<T, C> ? <Data>(...args: Payload<E, Data>) => A : (...args: Args<E>) => A

/** Name one event and pass its data, or pass a whole message whose type is known only at run time. */
export type Deliver<E extends Event, in out W, out A> = {
  <const K extends E["type"], Data>(
    event: K & Single<K>,
    ...data: K extends W[keyof W] ? Payload<Named<E, K>, Data> : Args<Named<E, K>>
  ): A
  <const M>(message: Capture<E & CheckMessage<W[keyof W], E, M>, M>): A
}
