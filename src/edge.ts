import type { Accepted, Bare, Tagged, Untagged, Variant } from "./model.js"

/** Try the next edge of an ordered choice. Its final edge must decide. */
export const skip = Symbol("skip")
export const decision = Symbol()
export const shape = Symbol()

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
      // Keep plain, serializable steps. Only emit imports the delivery loop.
      return Object.defineProperty(
        { _tag: "accepted" as const, kind, state: enter(data), outputs },
        deliver,
        { value: send },
      )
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

type Keys<T> = T extends unknown ? keyof T : never
type RouteFields<D> = D extends void
  ? { readonly _tag?: never; readonly [decision]?: never }
  : D extends unknown
    ? Readonly<D> & { readonly _tag?: never; readonly [decision]?: never }
    : never
type BareData<D> = [D] extends [never] ? false : [D] extends [void] ? true : {} extends D ? true : false
type PresentExtra<F, Extra extends keyof F> = {
  [K in Extra]-?: {} extends Pick<F, K> ? ([F[K]] extends [undefined] ? never : K) : K
}[Extra]
type NoExtraFields<D, F, Allowed = D extends void ? never : Exclude<keyof D, "_tag">> =
  Exclude<keyof F, Allowed> extends infer Extra extends keyof F
    ? [Extra] extends [never]
      ? true
      : [PresentExtra<F, Extra>] extends [never]
        ? true
        : false
    : true
type ArmFits<D, F> = D extends unknown
  ? D extends void
    ? [F] extends [RouteFields<void>]
      ? NoExtraFields<void, F>
      : false
    : [string extends keyof D ? true : Exclude<keyof F, Exclude<keyof D, "_tag">>] extends [never]
      ? [F] extends [Readonly<D>]
        ? true
        : false
      : [F] extends [RouteFields<D>]
        ? NoExtraFields<D, F>
        : false
  : never
type FieldsOk<D, Fields> = [
  Fields extends unknown ? (true extends ArmFits<D, Fields> ? true : false) : never,
] extends [true]
  ? true
  : false
export type DecisionOk<D, O, R, Pass, Res> = Res extends typeof skip
  ? [Pass] extends [never]
    ? false
    : true
  : Res extends Refusal<infer Reason>
    ? [Reason] extends [R]
      ? true
      : false
    : Res extends Emission<infer Fields, infer Out>
      ? [Out] extends [O]
        ? FieldsOk<D, Fields>
        : false
      : FieldsOk<D, Res>

type BranchOk<Map, F extends string, From extends Tagged, Event, O, R, C, Pass> = C extends unknown
  ? C extends string
    ? [Pass] extends [never]
      ? C extends keyof Map
        ? BareData<Map[C]>
        : false
      : false
    : C extends Route<From, Event, infer K extends string | null, infer Res>
      ? (K extends null ? F : K) extends infer Dest
        ? [
            Dest extends keyof Map
              ? [Map[Dest]] extends [never]
                ? false
                : DecisionOk<Map[Dest], O, R, Pass, Res>
              : false,
          ] extends [true]
          ? true
          : false
        : false
      : false
  : never

export type ChoiceOk<Map, F extends string, From extends Tagged, Event, O, R, C> = [
  C extends unknown
    ? C extends string | { readonly to: string | null }
      ? BranchOk<Map, F, From, Event, O, R, C, never>
      : C extends readonly [...infer Init, infer Last]
        ? | BranchOk<Map, F, From, Event, O, R, Init[number], typeof skip>
          | BranchOk<Map, F, From, Event, O, R, Last, never>
        : false
    : never,
] extends [true]
  ? true
  : false

type Fields<U> = U extends Tagged
  ? Untagged<U> & { readonly _tag?: never; readonly [decision]?: never }
  : never
type Choice<
  S extends Tagged,
  From extends Tagged,
  Event,
  O,
  R,
  Pass = never,
  Stay = Fields<Variant<S, From["_tag"]>>,
> =
  | ([Pass] extends [never] ? Bare<S> : never)
  | Route<From, Event, null, Stay | Emission<Stay, O> | Refusal<R> | Pass>
  | {
      [K in S["_tag"]]: Fields<Variant<S, K>> extends infer Next
        ? Route<From, Event, K, Next | Emission<Next, O> | Refusal<R> | Pass>
        : never
    }[S["_tag"]]

export type ChoiceOf<
  S extends Tagged,
  From extends Tagged,
  Event,
  O,
  R,
  Base = Choice<S, From, Event, O, R>,
> = Base | readonly [...Choice<S, From, Event, O, R, typeof skip>[], Base]

type One<C> = C extends readonly unknown[] ? C[number] : C
type Target<C, F> = C extends string
  ? C
  : C extends { to: null }
    ? F
    : C extends { to: infer K extends string }
      ? K
      : never
export type Destinations<C, F extends string> = Target<One<C>, F>
export type Mapped<C> = C extends { map: (...args: never[]) => infer D } ? D : never
export type Outputs<D> = D extends Emission<unknown, infer O extends Tagged> ? O : never
export type Reasons<D> = D extends Refusal<infer R> ? R : never
export type Result<C> = Mapped<One<C>>
export type { BareData, FieldsOk, Keys, One }
