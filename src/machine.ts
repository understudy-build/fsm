import type {
  AllBranches,
  Kinds,
  KindOf,
  Keys,
  Plan,
  ReplyNames,
  RowAt,
  Select,
  Table,
  Declaration,
  Selected,
  Refusals,
} from "./activity.js"
import type {
  CanDiscard,
  ResolveResults,
  Outcomes,
  Definition as Layout,
  Exact,
  WithShapes,
  ValidationOf,
  Validations,
} from "./author.js"
import type { Capture, CheckMessage, Exactly, Send, Stored, Stores, Ways } from "./direct.js"
import type { Destinations, Outputs, Quiet, Reasons } from "./edge.js"
import { build, type Definition } from "./graph.js"
import type {
  Built,
  CheckContract,
  Names as TreeNames,
  Draft,
  Hints,
  Initial,
  InitialData,
  InitialRow,
  CheckTree,
  DeclaredRows,
  GroupsOf,
} from "./hierarchy.js"
import type {
  bind,
  Bind,
  runtime,
  startup,
  Entry,
  Accepted,
  Args,
  Event,
  EventAt,
  IsNever,
  IsVoid,
  Input,
  Model,
  Named,
  Problem,
  Single,
  Snapshot,
  Step,
  StateAt,
  Variant,
} from "./model.js"
export type StateName<T> = T extends string
  ? T
  : T extends { readonly state: infer K extends string }
    ? K
    : never
type EventName<T> = T extends string
  ? T
  : T extends { readonly type: infer K extends string }
    ? K
    : never
export type RequiredEvents<Row> = {
  [K in keyof Row & string]-?: undefined extends Row[K]
    ? never
    : Row[K] extends Declaration
      ? never
      : K
}[keyof Row & string]
type Denied<C, R = Reasons<C>> = C extends string
  ? never
  : | (IsNever<C, R> extends true ? never : { readonly status: "refused"; readonly reason: R })
    | (C extends Quiet ? { readonly status: "ignored" } : never)
type Kind<C> = C extends string
  ? "enter"
  : C extends { to: infer K extends string | null }
    ? K extends null
      ? "stay"
      : "enter"
    : C extends readonly (infer B)[]
      ? Kind<B>
      : "enter"
type Automatic<T, F extends string> = F extends keyof T
  ? Extract<T[F][keyof T[F] & string], { readonly kind: "when"; readonly next: unknown }>["next"]
  : never
export type AutoTable<T> =
  "when" extends Kinds<T> ? { [F in keyof T as "when" extends KindOf<T[F]> ? F : never]: T[F] } : {}
export type Reach<T, F extends string, Seen = never> = [keyof T] extends [never]
  ? F
  : F extends Seen
    ? never
    : F extends keyof T
      ? F | Reach<T, Destinations<Automatic<T, F>, F>, Seen | F>
      : F
type TakenSimple<S extends Snapshot, F extends string, C> = [C] extends [string]
  ? Accepted<Variant<S, C & string>, never> & { readonly kind: "enter" }
  : Accepted<Variant<S, Destinations<C, F>>, Outputs<C>> & { readonly kind: Kind<C> }
type Taken<
  S extends Snapshot,
  F extends string,
  C,
  T,
  D extends string = Reach<T, Destinations<C, F>>,
> = [keyof T] extends [never]
  ? TakenSimple<S, F, C>
  : Automatic<T, D> extends infer W
    ? Accepted<Variant<S, D>, Outputs<C | W>> & { readonly kind: Kind<C | W> }
    : never
export type Strict<S extends Snapshot, F extends string, C, T, A = AutoTable<T>> =
  | ValidationOf<T, F, C>
  | ([keyof A] extends [never]
      ? [C] extends [string]
        ? Accepted<Variant<S, C & string>, never> & { readonly kind: "enter" }
        : TakenSimple<S, F, C> | Denied<C>
      : Taken<S, F, C, A> | Denied<C>)

type Follow<S extends Snapshot, E extends Event, T, F extends string, C, A> =
  Reach<A, Destinations<C, F>> extends infer D extends string
    ? | ValidationOf<T, F, C>
      | Denied<C>
      | (Taken<S, F, C, A, D> & { readonly next: Next<S, E, T, D> })
    : never

type TaskKeysAt<T, F extends string> = F extends keyof T ? Keys<T[F], "task"> : never
type Method<
  S extends Snapshot,
  E extends Event,
  T,
  F extends string,
  J extends string,
  C,
  A,
> = J extends `${infer N}.done`
  ? N extends TaskKeysAt<T, F>
    ? Named<E, J> extends { readonly data: infer V }
      ? <const Value extends V>(
          value: Value & NoInfer<true extends Stores<T, C, F> ? Exactly<J, V, Value> : unknown>,
        ) => Follow<S, E, T, F, Selected<T[F & keyof T], N, "task", Value, C>, A>
      : (...args: Args<Named<E, J>>) => Follow<S, E, T, F, C, A>
    : Send<T, C, Named<E, J>, Follow<S, E, T, F, C, A>, F>
  : Send<T, C, Named<E, J>, Follow<S, E, T, F, C, A>, F>

/** A pure cursor. Each method computes one step, retaining its exact possible destinations. */
export type Next<out S extends Snapshot, E extends Event, in out T, in out F extends string> = {
  readonly [J in RequiredEvents<RowAt<T, F>> & E["type"]]: Method<
    S,
    E,
    T,
    F,
    J,
    J extends keyof RowAt<T, F> ? RowAt<T, F>[J] : never,
    AutoTable<T>
  >
}

declare const measured: unique symbol
// TypeScript compares every member twice to measure a parameter without a variance modifier.
// Only the output is measured here. Its optional keys keep that comparison inconclusive, so
// machines with different arguments are still compared member by member.
export interface Machine<
  in out S extends Snapshot,
  in out E extends Event,
  O,
  out R,
  in out T,
  in out I,
  out P extends string,
  out G = unknown,
> {
  readonly [measured]?: Partial<Record<O extends string ? O : "", O>>
  readonly initial: Variant<S, Reach<AutoTable<T>, StateName<I>>>
  readonly [runtime]: import("./automatic.js").Flow
  readonly [startup]: (state?: Input<S>) => Entry<S>
  readonly states: Model<S, E>["states"]
  readonly edges: Model<S, E>["edges"]
  readonly next: Next<S, E, T, Reach<AutoTable<T>, StateName<I>>>
  readonly internal: readonly (P & E["type"])[]
  readonly [bind]: Bind
  readonly plans: readonly Plan[]
  /** Only events handled by every possible source are accepted. Use attempt for dynamic dispatch. */
  readonly step: <
    const F extends Input<S>,
    const J extends Input<Named<E, NoInfer<RequiredEvents<RowAt<T, StateName<F>>>>>>,
  >(
    state: F,
    event: J & NoInfer<CheckMessage<Ways<T>[StateName<F> & keyof Ways<T>], E, J>>,
  ) => Strict<
    S,
    StateName<F>,
    Select<
      T[StateName<F> & keyof T],
      J,
      RowAt<T, StateName<F>> extends infer Row
        ? EventName<J> extends keyof Row
          ? Row[EventName<J>]
          : never
        : never
    >,
    T
  >
  readonly attempt: Dispatch<S, E, Ways<T>, Step<S, O, R>>
  readonly can: Dispatch<S, E, Ways<T>, boolean>
  /** One membership check for each group, by its name. Undefined when the table has no group. */
  readonly groups: G
}

/** Any machine, once its types have done their work. */
export type RuntimeModel = Machine<Snapshot, Event, unknown, unknown, {}, unknown, never>
type Dispatch<in S extends Snapshot, in out E extends Event, in out W, out A> = <const F, const M>(
  state: Capture<Input<S>, F>,
  event: Capture<Input<E> & CheckMessage<W[StateName<F> & keyof W], E, M>, M>,
) => A

type Spec = {
  state: Record<string, unknown>
  event: Record<string, unknown>
  output?: unknown
  reason?: unknown
}
type Snapshots<T> = { [K in keyof T & string]: StateAt<K, T[K]> }[keyof T & string]
type Events<T> = { [K in keyof T & string]: EventAt<K, T[K]> }[keyof T & string]
type Out<A extends Spec> = A extends { output: infer O } ? O : unknown
type Reason<A extends Spec> = A extends { reason: infer R } ? R : unknown
type NeedsData<D, I, Row = unknown> =
  IsVoid<I, D> extends true
    ? unknown
    : CanDiscard<Row> extends true
      ? Problem<`'${I & string}' receives data. Use f.on(f.discard, { ... }) to keep it empty or start with { state: '${I & string}', data: ... }`>
      : Problem<`'${I & string}' needs its starting data. Write { state: '${I & string}', data: ... } instead of its name`>
// Data belongs to one state. With several possible names it could reach the wrong one.
type OneName<I> = [Single<I>] extends [never] ? Problem<"Name one state of this machine"> : unknown
// I is a const parameter, which would also make the data beside it read-only and literal. TypeScript looks
// for one among the types that the whole argument can have, and does not find it in a conditional type.
type Name<I> = I extends unknown ? I : never
/** The place where a machine starts, written like the `initial` of an actor. */
type Place<Row, D, I, V> =
  IsVoid<I, D> extends true
    ? { readonly state: I & (string | keyof NoInfer<V>); readonly data?: undefined }
    : {
        readonly state: I & OneName<NoInfer<I>> & (string | keyof NoInfer<V>)
        readonly data: Stored<NoInfer<Row>, NoInfer<D>, V>
      }
type Rows<T, S extends Snapshot> = ResolveResults<DeclaredRows<T>, S>
type Define<
  A extends Spec,
  S extends Snapshot = Snapshots<A["state"]>,
  E extends Event = Events<A["event"]>,
> = <
  const T extends Table<S, E> | Grouped<Table<S, E>>,
  const I extends S["state"],
  const P extends E["type"] = never,
  const D = never,
  const X extends S["state"] = never,
>(definition: {
  readonly initial:
    | (I & NoInfer<NeedsData<A["state"][I], I>>)
    | Place<Rows<T, S>[I & keyof Rows<T, S>], A["state"][I], I, D>
  readonly states: T &
    NoInfer<
      CheckContract<T, Table<S, E>, Exact<Rows<T, S>, S, E, Out<A>, Reason<A>>, I | X> &
        ([Extract<E["type"], `${string}.${string}`>] extends [never]
          ? unknown
          : Record<Extract<E["type"], ReplyNames<Rows<T, S>>>, never>)
    >
  readonly internal?: readonly (P & NoInfer<TreeNames<T>>)[]
  /** Other states an actor can start in. No event has to lead to them. */
  readonly starts?: readonly X[]
}) => Machine<
  S,
  E | Outcomes<Rows<T, S>>,
  A extends { output: infer O } ? O : Outputs<AllBranches<WithShapes<Rows<T, S>>, true>>,
  | (A extends { reason: infer R } ? R : Refusals<WithShapes<Rows<T, S>>>)
  | Validations<WithShapes<Rows<T, S>>>,
  WithShapes<Rows<T, S>>,
  I,
  P | ReplyNames<Rows<T, S>>,
  GroupsOf<T>
>
// A group holds some of the declared states, so the table alone need not list them all.
type Grouped<T> = { readonly [K in keyof T]?: T[K] } & { readonly [name: string]: object }

/**
 * Start in a state, or in `{ state, data }` when it stores data. The rows determine the public
 * events and the services an actor needs.
 */
export function machine<const T extends Layout, H, const I extends Initial<T>, D = never>(
  initial:
    | (Name<I> & NoInfer<NeedsData<InitialData<T, I>, I, InitialRow<T, I>>>)
    | Place<InitialRow<T, I, D>, InitialData<T, I, D>, I, D>,
  states: T & Draft<H> & NoInfer<Hints<H, I, D> & CheckTree<T, I, D>>,
): Built<T, I, never, D>
export function machine<
  const T extends Layout,
  H,
  const I extends Initial<T>,
  const P extends TreeNames<T> = never,
  D = never,
  const X extends Initial<T> = never,
>(definition: {
  readonly initial:
    | (Name<I> & NoInfer<NeedsData<InitialData<T, I>, I, InitialRow<T, I>>>)
    | Place<InitialRow<T, I, D>, InitialData<T, I, D>, I, D>
  readonly states: T & Draft<H> & NoInfer<Hints<H, I, D> & CheckTree<T, I, D, X>>
  readonly internal?: readonly P[]
  /** Other states an actor can start in. No event has to lead to them. */
  readonly starts?: readonly X[]
}): Built<T, I, P, D>
// Keep this an intersection. If any overload returns a plain function type, TypeScript first checks
// a call such as `actor(machine(...), options)` without its machine, and rejects the valid options.
/** Declare the states and events up front. The table still determines each edge and its result. */
export function machine<A extends Spec>(): Define<A> & Function
export function machine(
  initial?: Definition | Definition["initial"],
  states?: Definition["states"],
): unknown {
  if (initial === undefined) return build
  return build((states ? { initial, states } : initial) as Definition)
}
