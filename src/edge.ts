import type { Accepted, Bare, Tagged, Untagged, Variant } from "./model.js"

/** Try the next edge of an ordered choice. Its final edge must decide. */
export const skip = Symbol("skip")
export const decision = Symbol("decision")
export const shape = Symbol("state")

type Handler<O> = (output: O) => void
export type Delivery<O extends Tagged> =
  | Handler<O>
  | (string extends O["_tag"] ? never : { readonly [K in O["_tag"]]: Handler<Variant<O, K>> })

export const deliver = Symbol("deliver")
type Context<O extends Tagged> = {
  output: Delivery<O> | undefined
  current: () => boolean
  notify: (handle: Handler<O>, value: O) => void
}

export type Batch<O extends Tagged> = {
  readonly [deliver]?: (context: Context<O>) => void
}

export type Refusal<R> = {
  readonly [decision]: () => { _tag: "refused"; reason: R }
  readonly reason: R
}
export type Emission<D, O> = {
  readonly [decision]: (target: {
    kind: "stay" | "enter"
    enter: (fields: object) => Tagged
  }) => Accepted<Tagged, O>
  readonly data: D
  readonly outputs: readonly O[]
}

type Data = { readonly [key: string]: unknown; readonly [decision]?: never }
type Restored = { readonly [decision]: () => Accepted<Tagged, never> }
export type Body = Data | Refusal<unknown> | Emission<Data, Tagged> | Restored | typeof skip

/** Refuse a handled event, retaining the domain reason for UI, logs and tests. */
export function refuse<const R>(reason: R): Refusal<R> {
  return { [decision]: () => ({ _tag: "refused", reason }), reason }
}

function send<O extends Tagged>(this: Accepted<Tagged, O>, { output, current, notify }: Context<O>) {
  for (const item of this.outputs) {
    if (!current()) break
    if (typeof output === "function") notify(output, item)
    else if (output && Object.hasOwn(output, item._tag)) {
      // The output's tag selects exactly this variant.
      const handle = (output as unknown as Record<string, Handler<O>>)[item._tag]!
      notify(handle, item)
    } else throw new TypeError(`No output handler for "${item._tag}"`)
  }
}

/** Attach one output or an ordered batch to an accepted transition. */
export function emit<const D extends object, const O extends Tagged>(
  data: D,
  output: O | readonly O[],
): Emission<D, O> {
  const outputs = Array.isArray(output) ? output : [output as O]
  return {
    data,
    outputs,
    [decision]({ kind, enter }) {
      const step: Accepted<Tagged, O> = {
        _tag: "accepted",
        kind,
        state: enter(data),
        outputs,
      }
      // Keep plain, serializable steps. Only emit imports the delivery loop.
      return Object.defineProperty(step, deliver, { value: send })
    },
  }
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
export function stay<S, E, const D>(map: (state: S, event: E) => D): Route<S, E, null, D> {
  return { to: null, map }
}

type Fields<U> = U extends Tagged
  ? Untagged<U> & { readonly _tag?: never; readonly [decision]?: never }
  : never
type Choice<S extends Tagged, From extends Tagged, Event, O, R, Pass = never> =
  | ([Pass] extends [never] ? Bare<S> : never)
  | Route<
      From,
      Event,
      null,
      | Fields<Variant<S, From["_tag"]>>
      | Emission<Fields<Variant<S, From["_tag"]>>, O>
      | Refusal<R>
      | Pass
    >
  | {
      [K in S["_tag"]]: Route<
        From,
        Event,
        K,
        Fields<Variant<S, K>> | Emission<Fields<Variant<S, K>>, O> | Refusal<R> | Pass
      >
    }[S["_tag"]]

export type ChoiceOf<S extends Tagged, From extends Tagged, Event, O, R> =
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
