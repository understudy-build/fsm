import type { Declaration, Kinds, KindOf } from "./activity.js"
import type { ValidationOf } from "./author.js"
import type { Reasons, Quiet, Destinations, Outputs } from "./edge.js"
import type { Machine } from "./machine.js"
import type { IsNever, Snapshot, Accepted, Variant, Event } from "./model.js"

export type StateName<T> = T extends string
  ? T
  : T extends { readonly state: infer K extends string }
    ? K
    : never
export type EventName<T> = T extends string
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
export type Denied<C, R = Reasons<C>> = C extends string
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
export type Taken<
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

/** Any machine, once its types have done their work. */
export type RuntimeModel = Machine<Snapshot, Event, unknown, unknown, {}, unknown, never>
