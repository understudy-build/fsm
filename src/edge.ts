import type { State } from "./author.js"
import type { Bare, Tagged, Variant } from "./model.js"

/** Try the next edge of an ordered choice. Its final edge must decide. */
export const skip = Symbol("skip")
export const decision = Symbol("decision")
export const shape = Symbol("state")

export type Refusal<R> = { readonly [decision]: "refused"; readonly reason: R }
export type Emission<D, O> = {
  readonly [decision]: "emit"
  readonly data: D
  readonly outputs: readonly O[]
}

type Data = { readonly [key: string]: unknown; readonly [decision]?: never }
export type Body = Data | Refusal<unknown> | Emission<Data, Tagged> | typeof skip

/** Refuse a handled event, retaining the domain reason for UI, logs and tests. */
export function refuse<const R>(reason: R): Refusal<R> {
  return { [decision]: "refused", reason }
}

/** Attach one output or an ordered batch to an accepted transition. */
export function emit<const D extends object, const O extends Tagged>(
  data: D,
  output: O | readonly O[],
): Emission<D, O> {
  return { [decision]: "emit", data, outputs: Array.isArray(output) ? output : [output as O] }
}

export type Route<S, E, K extends string | null, D> = {
  readonly to: K
  readonly map: (state: S, event: E) => D
}

/** The mapper receives the exact source and event. Return only the destination fields. */
export function to<const K extends string, S, E, const D>(
  target: K,
  map: (state: S, event: E) => D,
): Route<S, E, K, D> {
  return { to: target, map }
}

/** Replace the current state's fields without leaving its visit. */
export function stay<S, E, const D>(map: (state: S, event: E) => D): Route<S, E, null, D>
/** Reuse a state shape as the input for this event. */
export function stay<S, E, const D>(
  input: State<E>,
  map: (state: S, event: E) => D,
): Route<S, E, null, D>
export function stay<S, E, D>(
  ...args: [map: (state: S, event: E) => D] | [input: State<E>, map: (state: S, event: E) => D]
) {
  if (args.length === 1) return { to: null, map: args[0] }
  const [input, map] = args
  return { to: null, map: (state: S, event: Tagged) => map(state, input[shape](event)) }
}

type Fields<U> = U extends Tagged
  ? Omit<U, "_tag"> & { readonly _tag?: never; readonly [decision]?: never }
  : never
type Choice<S extends Tagged, From, Event, O, R, Pass = never> =
  | ([Pass] extends [never] ? Bare<S> : never)
  | Route<From, Event, null, Fields<From> | Emission<Fields<From>, O> | Refusal<R> | Pass>
  | {
      [K in S["_tag"]]: Route<
        From,
        Event,
        K,
        Fields<Variant<S, K>> | Emission<Fields<Variant<S, K>>, O> | Refusal<R> | Pass
      >
    }[S["_tag"]]

export type ChoiceOf<S extends Tagged, From, Event, O, R> =
  | Choice<S, From, Event, O, R>
  | readonly [...Choice<S, From, Event, O, R, typeof skip>[], Choice<S, From, Event, O, R>]

type One<C> = C extends readonly (infer A)[] ? A : C
type Target<C, F> = C extends string
  ? C
  : C extends { to: null }
    ? F
    : C extends { to: infer K extends string }
      ? K
      : never
export type Destinations<C, F extends string> = Target<One<C>, F>
type Mapped<C> = C extends { map: (...args: never[]) => infer D } ? D : never
type Values<T> = T extends unknown ? T[keyof T] : never
export type Decisions<T> = Mapped<One<Values<Values<T>>>>
export type Outputs<D> = D extends Emission<unknown, infer O extends Tagged> ? O : never
export type Reasons<D> = D extends Refusal<infer R> ? R : never
export type Result<C> = Mapped<One<C>>

// A generic callback return type evades TypeScript's excess-property check.
// Check the inferred fields against the selected tag, including branches that emit.
type Payload<D> =
  D extends Emission<infer Fields, unknown>
    ? Fields
    : D extends Refusal<unknown> | typeof skip
      ? never
      : D
type Extra<S extends Tagged, C, F extends string> = C extends { to: string | null }
  ? Exclude<Keys<Payload<Mapped<C>>>, Exclude<Keys<Variant<S, Target<C, F>>>, "_tag">>
  : never
type Keys<T> = T extends unknown ? keyof T : never
export type Check<S extends Tagged, C, F extends string> = [Extra<S, One<C>, F>] extends [never]
  ? unknown
  : { readonly unexpectedFields: Extra<S, One<C>, F> }
