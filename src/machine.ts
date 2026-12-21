import type {
  Built,
  Names as TreeNames,
  InitialState,
  CheckTree,
  Table as FlatTable,
} from "./hierarchy.js"
import type {
  Outcomes,
  Definition as Layout,
  EventNames,
  Exact,
  StateRow,
  WithShapes,
} from "./author.js"
import type {
  bind,
  Bind,
  runtime,
  startup,
  Entry,
  Accepted,
  Args,
  Input,
  Model,
  Tagged,
  Untagged,
  Variant,
} from "./model.js"
import { build, type Definition } from "./graph.js"
import type {
  AllDecisions,
  CellValues,
  Keys,
  Plan,
  ReplyTags,
  RowAt,
  Select,
  Table,
  Declaration,
  Selected,
  Refusals,
} from "./activity.js"
import type { Destinations, Outputs, Reasons, Result } from "./edge.js"
export type Tag<T> = T extends string ? T : T extends Tagged ? T["_tag"] : never
export type RequiredEvents<Row> = [
  string extends keyof Row ? true : Extract<Row[keyof Row & string], Declaration | undefined>,
] extends [never]
  ? keyof Row & string
  : {
      [K in keyof Row]-?: undefined extends Row[K] ? never : Row[K] extends Declaration ? never : K
    }[keyof Row] &
      string
type Denied<C> =
  Reasons<Result<C>> extends infer R
    ? [R] extends [never]
      ? never
      : { readonly _tag: "refused"; readonly reason: R }
    : never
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
export type AutoTable<T> = [
  Extract<CellValues<T>, { readonly kind: "when"; readonly next: unknown }>,
] extends [never]
  ? {}
  : {
      [
        F in keyof T as [
          Extract<T[F][keyof T[F] & string], { readonly kind: "when"; readonly next: unknown }>,
        ] extends [never]
          ? never
          : F
      ]: T[F]
    }
export type Reach<T, F extends string, Seen = never> = [keyof T] extends [never]
  ? F
  : F extends Seen
    ? never
    : F extends keyof T
      ? F | Reach<T, Destinations<Automatic<T, F>, F>, Seen | F>
      : F
type TakenSimple<S extends Tagged, F extends string, C> = [C] extends [string]
  ? Accepted<Variant<S, C & string>, never> & { readonly kind: "enter" }
  : Accepted<Variant<S, Destinations<C, F>>, Outputs<Result<C>>> & { readonly kind: Kind<C> }
type Taken<
  S extends Tagged,
  F extends string,
  C,
  T,
  D extends string = Reach<T, Destinations<C, F>>,
> = [keyof T] extends [never]
  ? TakenSimple<S, F, C>
  : Automatic<T, D> extends infer W
    ? Accepted<Variant<S, D>, Outputs<Result<C | W>>> & { readonly kind: Kind<C | W> }
    : never
export type Strict<S extends Tagged, F extends string, C, T = {}> = [keyof T] extends [never]
  ? [C] extends [string]
    ? Accepted<Variant<S, C & string>, never> & { readonly kind: "enter" }
    : TakenSimple<S, F, C> | Denied<C>
  : Taken<S, F, C, T> | Denied<C>

type Follow<S extends Tagged, E extends Tagged, T, F extends string, C, A> =
  Reach<A, Destinations<C, F>> extends infer D extends string
    ? Denied<C> | (Taken<S, F, C, A, D> & { readonly next: Next<S, E, T, D> })
    : never

type TaskKeysAt<T, F extends string> = F extends keyof T ? Keys<T[F], "task"> : never
type Method<
  S extends Tagged,
  E extends Tagged,
  T,
  F extends string,
  J extends string,
  C,
  A,
> = J extends `${infer N}.done`
  ? N extends TaskKeysAt<T, F>
    ? Variant<E, J> extends { readonly value: infer V }
      ? <const Value extends V>(fields: {
          readonly value: Value
          readonly _tag?: never
        }) => Follow<S, E, T, F, Selected<T[F & keyof T], N, "task", Value, C>, A>
      : (...args: Args<Variant<E, J>>) => Follow<S, E, T, F, C, A>
    : (...args: Args<Variant<E, J>>) => Follow<S, E, T, F, C, A>
  : (...args: Args<Variant<E, J>>) => Follow<S, E, T, F, C, A>

/** A pure cursor. Each method computes one step, retaining its exact possible destinations. */
export type Next<out S extends Tagged, E extends Tagged, in out T, in out F extends string> = {
  readonly [J in RequiredEvents<RowAt<T, F>> & E["_tag"]]: Method<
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
  in out S extends Tagged,
  in out E extends Tagged,
  O extends Tagged,
  out R,
  in out T,
  in out I,
  out P extends string,
> extends Model<S, E, O, R> {
  readonly [measured]?: { readonly [K in O["_tag"]]?: never }
  readonly initial: Variant<S, Reach<AutoTable<T>, Tag<I>>>
  readonly [runtime]: import("./automatic.js").Flow
  readonly [startup]: (state?: S) => Entry<S>
  readonly next: Next<S, E, T, Reach<AutoTable<T>, Tag<I>>>
  readonly internal: readonly (P & E["_tag"])[]
  readonly [bind]: Bind
  readonly plans: readonly Plan[]
  /** Only events handled by every possible source are accepted. Use attempt for dynamic dispatch. */
  readonly step: <
    const F extends Input<S>,
    const J extends Input<Variant<E, NoInfer<RequiredEvents<RowAt<T, Tag<F>>>>>>,
  >(
    state: F,
    event: J,
  ) => Strict<
    S,
    Tag<F>,
    Select<
      T[Tag<F> & keyof T],
      J,
      RowAt<T, Tag<F>> extends infer Row ? (Tag<J> extends keyof Row ? Row[Tag<J>] : never) : never
    >,
    AutoTable<T>
  >
  readonly can: (state: Input<S>, event: Input<E>) => boolean
}

type IsUnion<T, All = T> = T extends unknown ? ([All] extends [T] ? false : true) : never
type ReadonlyShape<T> = T extends readonly (infer U)[]
  ? readonly ReadonlyShape<U>[]
  : T extends (...args: never[]) => unknown
    ? T
    : T extends object
      ? { readonly [K in keyof T]: ReadonlyShape<T[K]> }
      : T
type ExplicitExtra<T, Extra extends keyof T> = {
  [K in Extra]-?: {} extends Pick<T, K> ? ([T[K]] extends [undefined] ? never : K) : K
}[Extra]
type ExtraKeysOf<I extends Tagged, V extends Tagged> =
  Exclude<keyof Untagged<I>, keyof Untagged<V>> extends infer Extra extends keyof I
    ? [Extra] extends [never]
      ? never
      : ExplicitExtra<I, Extra>
    : never
type InitialArmFits<V extends Tagged, I extends Tagged> = V extends unknown
  ? [I] extends [ReadonlyShape<V>]
    ? [ExtraKeysOf<I, V>] extends [never]
      ? true
      : false
    : false
  : never
type ExtraInitial<I, S extends Tagged> = I extends Tagged
  ? Variant<S, I["_tag"]> extends infer V extends Tagged
    ? true extends IsUnion<V>
      ? true extends InitialArmFits<V, I>
        ? never
        : ExtraKeysOf<I, V> extends infer E
          ? [E] extends [never]
            ? I
            : E
          : never
      : ExtraKeysOf<I, V>
    : never
  : never
type ExactInitial<I, S extends Tagged> = [I] extends [string]
  ? unknown
  : [ExtraInitial<I, S>] extends [never]
    ? unknown
    : { readonly unexpectedFields: ExtraInitial<I, S> }
type RowStateAt<F, K extends string> = K extends keyof F
  ? { readonly _tag: K } & (F[K] extends StateRow<infer S, unknown> ? Readonly<S> : unknown)
  : never
type ExtraRowInitial<F, I> = I extends Tagged
  ? RowStateAt<F, I["_tag"]> extends infer S extends Tagged
    ? [S] extends [never]
      ? never
      : ExtraInitial<I, S>
    : never
  : never
type ExactRowInitial<T, I> = [I] extends [string]
  ? unknown
  : ExtraRowInitial<FlatTable<T>, I> extends infer Extra
    ? [Extra] extends [never]
      ? unknown
      : { readonly unexpectedFields: Extra }
    : unknown
type Spec = { state: Tagged; event: Tagged; output?: Tagged; reason?: unknown }
type Out<A extends Spec> = A extends { output: infer O extends Tagged } ? O : Tagged
type Reason<A extends Spec> = A extends { reason: infer R } ? R : unknown
type Define<A extends Spec, S extends Tagged = A["state"], E extends Tagged = A["event"]> = <
  const T extends Table<S, E>,
  const I extends Input<S>,
  const P extends EventNames<T> & E["_tag"] = never,
>(definition: {
  readonly initial: I & NoInfer<ExactInitial<I, S>>
  readonly states: T &
    NoInfer<
      (T extends Exact<T, S, E, Out<A>, Reason<A>> ? unknown : Exact<T, S, E, Out<A>, Reason<A>>) &
        ([Extract<E["_tag"], `${string}.${string}`>] extends [never]
          ? unknown
          : Record<Extract<E["_tag"], ReplyTags<T>>, never>)
    >
  readonly internal?: readonly P[]
}) => Machine<
  S,
  E | Outcomes<T>,
  A extends { output: infer O extends Tagged } ? O : Outputs<AllDecisions<WithShapes<T>, true>>,
  A extends { reason: infer R } ? R : Refusals<WithShapes<T>>,
  WithShapes<T>,
  I,
  P | ReplyTags<T>
>

/** Infer public events and service bindings from the direct rows. */
export function machine<const T extends Layout, const I extends InitialState<T>>(
  initial: I & NoInfer<ExactRowInitial<T, I>>,
  states: T & NoInfer<CheckTree<T>>,
): Built<T, I>
export function machine<
  const T extends Layout,
  const I extends InitialState<T>,
  const P extends TreeNames<T> = never,
>(definition: {
  readonly initial: I & NoInfer<ExactRowInitial<T, I>>
  readonly states: T & NoInfer<CheckTree<T>>
  readonly internal?: readonly P[]
}): Built<T, I, P>
/** Bring existing tagged unions. The table still determines each edge and its result. */
export function machine<A extends Spec>(): Define<A>
export function machine(definition?: unknown, states?: Layout): unknown {
  if (definition === undefined) return build
  return build((states ? { initial: definition, states } : definition) as Definition)
}
