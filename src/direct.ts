import type { Behaves, DataOk, Keys, One, Target } from "./edge.js"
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
import type { State } from "./on.js"
import type { Direct } from "./to.js"

// A direct transition stores the data it receives, so that data follows the rule for a mapper's result.

type Extra<D, V> = Exclude<Keys<V>, Keys<D>>
type Label<K> = K extends string | number ? `'${K}'` : "with a symbol key"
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
type Parsed<Row> = Row extends State<unknown, infer I> ? I : never
/** Only a direct edge to a trusted record stores the payload without checking its fields. */
export type Stores<T, C, F = never> =
  One<C> extends infer B
    ? B extends string | Direct<string | null>
      ? Target<B, F> extends infer K extends keyof T
        ? T[K] extends State<infer D, never>
          ? IsKnown<B, D> extends true
            ? true extends Plain<B, D>
              ? true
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
type CheckStart<Row, D, V> =
  IsNever<Row, Parsed<Row>> extends true ? CheckFields<Row, D, V> : unknown
export type Known<X> = unknown extends X ? never : X
/**
 * The events that store their data directly, by the state that takes them. A message needs only
 * these names, so machines whose other edges differ still compare.
 */
export type Ways<T> = {
  [F in keyof T as [StoredNames<T, T[F], F>] extends [never] ? never : F]: StoredNames<T, T[F], F>
}
type StoredNames<T, R, F> = {
  [K in keyof R & string]: R[K] extends { readonly spec: { readonly done: infer D } }
    ? true extends Stores<T, D, F>
      ? `${K}.done`
      : never
    : true extends Stores<T, R[K], F>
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
export type Send<T, C, E extends Event, A, F> =
  true extends Stores<T, C, F> ? <Data>(...args: Payload<E, Data>) => A : (...args: Args<E>) => A

type EventName = "Name one public event"
// A single string reaches the message overload when the name is wrong or
// the event needs data. Keep the error about the call the user wrote.
type Message<E extends Event, Names, M> =
  Fits<E, M, string> extends true
    ? [M] extends [Single<E["type"] & M>]
      ? string & Problem<`Pass the data for '${M & string}' as the second argument`>
      : E["type"] & Problem<EventName>
    : E & CheckMessage<Names, E, M>

/** Name one event and pass its data, or pass a whole message whose type is known only at run time. */
export type Deliver<E extends Event, in out W, out A> = {
  <const K extends E["type"], Data>(
    event: K & ([Single<K>] extends [never] ? Problem<EventName> : unknown),
    ...data: K extends W[keyof W] ? Payload<Named<E, K>, Data> : Args<Named<E, K>>
  ): A
  <const M>(message: Capture<Message<E, W[keyof W], M>, M>): A
}
