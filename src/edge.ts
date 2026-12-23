import type { Accepted, IsVoid, Snapshot } from "./model.js"

/** Try the next edge of an ordered choice. Its final edge must decide. */
export const skip = Symbol()
export const decision = Symbol()
export const shape = Symbol()

export type Delivery<O> = (output: O) => void

export const deliver = Symbol()
type Context<O> = {
  output: Delivery<O> | undefined
  current: () => boolean
  notify: (handle: Delivery<O>, value: O) => void
}

export type Batch<O> = {
  readonly [deliver]?: (context: Context<O>) => void
}

export type Refusal<R> = {
  readonly [decision]: () => { status: "refused"; reason: R }
  readonly reason: R
}
export type Emission<D, O> = {
  readonly [decision]: (target: {
    kind: "stay" | "enter"
    enter: (data: unknown) => Snapshot
  }) => Accepted<Snapshot, O>
  readonly data: D
  readonly outputs: readonly O[]
}

/** Refuse a handled event, retaining the domain reason for UI, logs and tests. */
export function refuse<const R>(reason: R): Refusal<R> {
  return { [decision]: () => ({ status: "refused", reason }), reason }
}

function send<O>(this: Accepted<Snapshot, O>, { output, current, notify }: Context<O>) {
  for (const item of this.outputs) {
    if (!current()) break
    if (!output) throw new TypeError("Missing output handler")
    notify(output, item)
  }
}

/** Enter with a value the author did not map. A worker may return anything, even a refusal. */
export function forward(data: unknown): Pick<Emission<unknown, never>, typeof decision> {
  return {
    [decision]: ({ kind, enter }) => ({ status: "accepted", kind, ...enter(data), outputs: [] }),
  }
}

/** Attach outputs, in order, to an accepted transition. */
export function emit<const D, const O extends readonly [unknown, ...unknown[]]>(
  data: D,
  ...outputs: O
): Emission<D, O[number]> {
  return {
    data,
    outputs,
    [decision]({ kind, enter }) {
      // Keep plain, serializable steps. Only emit imports the delivery loop.
      return Object.defineProperty(
        { status: "accepted" as const, kind, ...enter(data), outputs },
        deliver,
        { value: send },
      )
    },
  }
}

export type Route<S, E, K extends string | null, D> = {
  readonly to: K
  readonly map: (data: S, payload: E) => D
}

/** A route without a mapper stores the event's payload, so the event takes its type from the state. */
export type Direct<K extends string | null> = { readonly to: K; readonly map?: undefined }

/** Enter a state, which starts a new visit even from the same state. A mapper computes its data. */
export function to<const K extends string>(target: K): Direct<K>
export function to<const K extends string, S, E, const D>(
  target: K,
  map: (data: S, payload: E) => D,
): Route<S, E, K, D>
export function to(target: string, map?: unknown): unknown {
  return { to: target, map }
}

/** Replace the current state's data without leaving its visit. */
export function stay(): Direct<null>
export function stay<S, E, const D>(map: (data: S, payload: E) => D): Route<S, E, null, D>
export function stay(map?: unknown): unknown {
  return { to: null, map }
}

declare const quiet: unique symbol
/** Marks a route that can leave its event unhandled, as when no region takes it. */
export type Quiet = { readonly [quiet]: true }

type Keys<T> = T extends unknown ? keyof T : never
type BareData<D> = [D] extends [never] ? false : IsVoid<D>
type PresentExtra<F, Extra extends keyof F> = {
  [K in Extra]-?: {} extends Pick<F, K> ? ([F[K]] extends [undefined] ? never : K) : K
}[Extra]
// A Map or a subclass adds members to the type a state declares. Only a plain record can have a typo.
// A type without fields, such as unknown or object, accepts any.
type Behaves<D> = [keyof D] extends [never]
  ? true
  : [Extract<D[keyof D], (...args: never[]) => unknown>] extends [never]
    ? false
    : true
type Exact<D, F> = F extends object
  ? F extends readonly unknown[]
    ? true
    : Exclude<keyof F, keyof D> extends infer Extra extends keyof F
      ? [Extra] extends [never]
        ? true
        : [PresentExtra<F, Extra>] extends [never]
          ? true
          : Behaves<D>
      : true
  : true
type ArmFits<D, F> = D extends unknown ? ([F] extends [D] ? Exact<D, F> : false) : never
type IsAny<T> = 0 extends 1 & T ? true : false
// Untyped data enters only a state that promises nothing about it.
type DataOk<D, F> = unknown extends D
  ? true
  : IsAny<F> extends true
    ? false
    : [D] extends [void]
      ? [F] extends [void]
        ? true
        : false
      : [F extends unknown ? (true extends ArmFits<D, F> ? true : false) : never] extends [true]
        ? true
        : false
export type DecisionOk<D, O, R, Pass, Res> =
  IsAny<Res> extends true
    ? DataOk<D, Res>
    : Res extends typeof skip
      ? [Pass] extends [never]
        ? false
        : true
      : Res extends Refusal<infer Reason>
        ? [Reason] extends [R]
          ? true
          : false
        : Res extends Emission<infer Data, infer Out>
          ? [Out] extends [O]
            ? DataOk<D, Data>
            : false
          : DataOk<D, Res>

type BranchOk<Map, F extends string, From, Event, O, R, C, Pass> = C extends unknown
  ? C extends string
    ? [Pass] extends [never]
      ? C extends keyof Map
        ? BareData<Map[C]>
        : false
      : false
    : C extends Direct<infer K extends string>
      ? K extends keyof Map
        ? BareData<Map[K]>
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

export type ChoiceOk<Map, F extends string, From, Event, O, R, C> = [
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

type One<C> = C extends readonly unknown[] ? C[number] : C
export type Target<C, F = null> = C extends string
  ? C
  : C extends { to: infer K extends string | null }
    ? K extends null
      ? F
      : K
    : never
export type Destinations<C, F extends string> = Target<One<C>, F>
// Read each branch on its own. In a union, one mapper that returns unknown would hide the others.
// Data typed any matches every shape, but declares no output and no reason.
export type Outputs<C> =
  One<C> extends infer B
    ? B extends { map: (...args: never[]) => infer D }
      ? unknown extends D
        ? never
        : D extends Emission<unknown, infer O>
          ? O
          : never
      : never
    : never
export type Reasons<C> =
  One<C> extends infer B
    ? B extends { map: (...args: never[]) => infer D }
      ? unknown extends D
        ? never
        : D extends Refusal<infer R>
          ? R
          : never
      : never
    : never
export type { BareData, Behaves, DataOk, IsAny, Keys, One }
