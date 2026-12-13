import type {
  Inferred,
  Valid,
  Start,
  Definition as Layout,
  EventNames,
  Entries,
  Exact,
} from "./author.js"
import type { names, Accepted, Args, Input, Model, Tagged, Variant } from "./model.js"
import { build, type Definition } from "./graph.js"
import type { Decisions, Destinations, Outputs, Reasons, Result } from "./edge.js"
import type { Plan, Replies, Rows, Select, Table, Declaration, Names, Selected } from "./activity.js"
type Tag<T> = T extends string ? T : T extends Tagged ? T["_tag"] : never
type At<T, K, J> = K extends keyof T ? (J extends keyof T[K] ? T[K][J] : never) : never
export type RequiredEvents<Row> = {
  [K in keyof Row]-?: undefined extends Row[K] ? never : Row[K] extends Declaration ? never : K
}[keyof Row] &
  string
type Denied<C> = [Reasons<Result<C>>] extends [never]
  ? never
  : { readonly _tag: "refused"; readonly reason: Reasons<Result<C>> }
type Kind<C> = C extends readonly (infer B)[] ? Kind<B> : C extends { to: null } ? "stay" : "enter"
type Taken<S extends Tagged, F extends string, C> = Accepted<
  Variant<S, Destinations<C, F>>,
  Outputs<Result<C>>
> & { readonly kind: Kind<C> }
export type Strict<S extends Tagged, F extends string, C> = Taken<S, F, C> | Denied<C>

type Follow<S extends Tagged, E extends Tagged, T, F extends string, C> =
  | Denied<C>
  | (Taken<S, F, C> & { readonly next: Next<S, E, T, Destinations<C, F>> })

type Method<
  S extends Tagged,
  E extends Tagged,
  T,
  F extends string,
  J extends string,
  Standard = (...args: Args<Variant<E, J>>) => Follow<S, E, T, F, At<Rows<T>, F, J>>,
> = J extends `${infer N extends Names<T>}.done`
  ? Variant<E, J> extends { readonly value: infer V }
    ? <const Value extends V>(fields: {
        readonly value: Value
        readonly _tag?: never
      }) => Follow<S, E, T, F, Selected<T[F & keyof T], N, Value, At<Rows<T>, F, J>>>
    : Standard
  : Standard

/** A pure cursor. Each method computes one step, retaining its exact possible destinations. */
export type Next<S extends Tagged, E extends Tagged, T, F extends string> = {
  readonly [J in RequiredEvents<Rows<T>[F & keyof Rows<T>]> & E["_tag"]]: Method<S, E, T, F, J>
}

export interface Machine<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends string,
> extends Model<S, E, O, R> {
  readonly initial: Variant<S, Tag<I>>
  readonly next: Next<S, E, T, Tag<I>>
  readonly internal: readonly (P & E["_tag"])[]
  readonly [names]: (state: Tagged) => Iterable<string>
  readonly plans: readonly Plan[]
  /** Only events handled by every possible source are accepted. Use attempt for dynamic dispatch. */
  readonly step: <
    const F extends Input<S>,
    const J extends Input<Variant<E, RequiredEvents<Rows<T>[NoInfer<Tag<F>> & keyof Rows<T>]>>>,
  >(
    state: F,
    event: J,
  ) => Strict<S, Tag<F>, Select<T[Tag<F> & keyof T], J, At<Rows<T>, Tag<F>, Tag<J>>>>
  readonly can: (state: Input<S>, event: Input<E>) => boolean
}

type Spec = { state: Tagged; event: Tagged; output?: Tagged; reason?: unknown }
type Out<A extends Spec> = A extends { output: infer O extends Tagged } ? O : Tagged
type Reason<A extends Spec> = A extends { reason: infer R } ? R : unknown
type Define<A extends Spec, S extends Tagged = A["state"], E extends Tagged = A["event"]> = <
  const T extends Table<S, E, Out<A>, Reason<A>, Entries<NoInfer<T>, S>>,
  const I extends Input<S>,
  const P extends EventNames<T> & E["_tag"] = never,
>(definition: {
  readonly initial: I
  readonly states: T &
    (T extends Exact<T, S, E, Out<A>, Reason<A>> ? unknown : Exact<T, S, E, Out<A>, Reason<A>>) &
    Record<Extract<E["_tag"], Replies<T>["_tag"]>, never>
  readonly internal?: readonly P[]
}) => Machine<
  S,
  E | Replies<T>,
  A extends { output: infer O extends Tagged } ? O : Outputs<Decisions<Rows<T>>>,
  A extends { reason: infer R } ? R : Reasons<Decisions<Rows<T>>>,
  T,
  I,
  P | Replies<T>["_tag"]
>

/** Infer public events and service bindings from the direct rows. */
export function machine<const T extends Layout, const I extends Start<T>>(
  initial: I,
  states: T & Valid<NoInfer<T>>,
): Inferred<T, I>
export function machine<
  const T extends Layout,
  const I extends Start<T>,
  const P extends EventNames<T> = never,
>(definition: {
  readonly initial: I
  readonly states: T & Valid<NoInfer<T>>
  readonly internal?: readonly P[]
}): Inferred<T, I, P>
/** Bring existing tagged unions. The table still determines each edge and its result. */
export function machine<A extends Spec>(): Define<A>
export function machine(definition?: unknown, states?: Layout): unknown {
  if (definition === undefined) return build
  return build((states ? { initial: definition, states } : definition) as Definition)
}
