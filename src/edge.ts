import type { Plan } from "./activity.js"
import { invalid } from "./model.js"
import type {
  Accepted,
  All,
  Fits,
  IsAny,
  IsKnown,
  IsNever,
  IsUnknown,
  IsVoid,
  Problem,
  Proved,
  Snapshot,
  Surely,
} from "./model.js"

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
  readonly [decision]: (
    enter: <T>(data: unknown, outputs: readonly T[]) => Accepted<Snapshot, T>,
  ) => Accepted<Snapshot, O>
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

/** Attach outputs, in order, to an accepted transition. */
export function emit<const D, const O extends readonly [unknown, ...unknown[]]>(
  data: D,
  ...outputs: O
): Emission<D, O[number]> {
  return {
    data,
    outputs,
    [decision](enter) {
      // Only emit imports the delivery loop.
      return Object.defineProperty(enter(data, outputs), deliver, { value: send })
    },
  }
}

/** A call that a step starts in the state it leads to. It is a description, so a pure step shows it. */
export type Start = { readonly name: string; readonly input?: unknown }
export type Started<D, C> = Emission<D, never> & { readonly calls: C }

/**
 * Start a call by name or pass inputs as `{ name: input }`. The second argument is the new state data.
 * The actor runs the calls once the step commits.
 */
export function start<const N extends string, const D>(
  call: N,
  data: D,
): Started<D, { readonly [K in N]: undefined }>
export function start<const C extends Readonly<Record<string, unknown>>, const D>(
  calls: C,
  data: D,
): Started<D, C>
export function start(calls: string | Readonly<Record<string, unknown>>, data: unknown): unknown {
  const starts: Start[] =
    typeof calls === "string"
      ? [{ name: calls }]
      : Object.entries(calls).map(([name, input]) => ({ name, input }))
  return {
    data,
    calls,
    outputs: [],
    [decision](enter: (data: unknown) => Snapshot, plans: readonly Plan[]) {
      const step = enter(data)
      for (const { name } of starts)
        if (!plans.some((job) => "asked" in job && job.name === name && job.from.has(step.state)))
          invalid(`"${step.state}" has no call "${name}"`)
      return { ...step, starts }
    },
  }
}

export type Route<S, E, K extends string | null, D> = {
  readonly to: K
  readonly map: (data: S, payload: E) => D
}

/** A route without a mapper stores the event's payload, so the event takes its type from the state. */
export type Direct<K extends string | null> = { readonly to: K; readonly map?: undefined }

// TypeScript prints this union's name on both property reads and destructuring.
// Extract keeps the hint inside State, so a mapper that forwards or narrows
// unknown data never adds a diagnostic type to its result.
type Undeclared<State, Hint extends string> = State | Extract<State, Problem<Hint>>
type Mapper<S, E, D> = <State>(
  data: S &
    (unknown extends S
      ? Undeclared<State, "Declare the state with f.on(f.data<T>, { ... })">
      : unknown),
  payload: E,
) => D

/** A mapper without parameters runs on any data, so its route says nothing about the state it is in. */
type Mapped<F, S, E, K extends string | null, D> = F extends (...args: infer A) => unknown
  ? A extends []
    ? Fixed<K, D>
    : Route<S, E, K, D>
  : Route<S, E, K, D>
type Fixed<K extends string | null, D> = { readonly to: K; readonly map: () => D }

/**
 * TypeScript types the arguments of a call from left to right, but the mapper of a nested call at once, before
 * the call around it knows more. It leaves a nested call for last when one of its overloads is generic
 * and returns a function. So each function that takes a mapper has this overload, which nothing can call:
 * `run(async (city) => ..., { done: to("ready", (_, result) => ...) })` then knows its result.
 */
export type Late = [never, never, never]

/** Enter a state, which starts a new visit even from the same state. A mapper computes its data. */
export function to<const K extends string>(target: K): Direct<K>
export function to<const K extends string, S, E, const D, F>(
  target: K,
  map: Mapper<S, E, D> & F,
): Mapped<F, S, E, K, D>
export function to<T>(...late: Late): () => T
export function to(target: string, map?: unknown): unknown {
  return { to: target, map }
}

/** Replace the current state's data without leaving its visit. */
export function stay(): Direct<null>
export function stay<S, E, const D, F>(map: Mapper<S, E, D> & F): Mapped<F, S, E, null, D>
export function stay<T>(...late: Late): () => T
export function stay(map?: unknown): unknown {
  return { to: null, map }
}

declare const quiet: unique symbol
/** Marks a route that can leave its event unhandled, as when no region takes it. */
export type Quiet = { readonly [quiet]: true }

type Keys<T> = T extends unknown ? keyof T : never
// A state whose data is never cannot be entered.
type BareData<Site, D> = Surely<
  Site,
  D,
  [D] extends [never] ? false : unknown extends D ? false : [D] extends [void] ? true : false
>
type PresentExtra<Site, F, Extra extends keyof F> = {
  [K in Extra]-?: {} extends Pick<F, K> ? (Fits<Site, F[K], undefined> extends true ? never : K) : K
}[Extra]
// A Map or a subclass adds members to the type a state declares. Only a plain record can have a typo.
// A type without fields, such as unknown or object, accepts any.
type Behaves<Site, D> = [keyof D] extends [never]
  ? true
  : Fits<Site, true, Calls<D[keyof D]>> extends true
    ? true
    : false
type Calls<V> = V extends (...args: never[]) => unknown ? true : false
type Exact<Site, D, F> = F extends object
  ? F extends readonly unknown[]
    ? true
    : Exclude<keyof F, keyof D> extends infer Extra extends keyof F
      ? [Extra] extends [never]
        ? true
        : [PresentExtra<Site, F, Extra>] extends [never]
          ? true
          : Behaves<Site, D>
      : true
  : true
type ArmFits<Site, D, F> = D extends unknown
  ? Fits<Site, F, D> extends true
    ? Exact<Site, D, F>
    : false
  : never
// Untyped data enters only a state that promises nothing about it.
type DataOk<Site, D, F> = Proved<Site, Plainly<D, F>> extends true ? true : Checked<Site, D, F>
// Most data declares exactly the fields of its state. Answer that before the costly questions.
type Plainly<D, F> = unknown extends D
  ? false
  : [D] extends [never]
    ? false
    : 0 extends 1 & F
      ? false
      : [F] extends [D]
        ? [Keys<F>] extends [keyof D]
          ? true
          : false
        : false
type Checked<Site, D, F, A = ArmsFit<Site, D, F>> =
  IsUnknown<Site, D> extends true
    ? true
    : IsAny<Site, F> extends true
      ? false
      : IsVoid<Site, D> extends true
        ? Fits<Site, F, void>
        : Proved<Site, A> extends true
          ? true
          : Fits<Site, false, A> extends true
            ? false
            : // The fields of an open T are unknown, so its data only has to be assignable.
              Fits<Site, F, D>
type ArmsFit<Site, D, F> = F extends unknown
  ? true extends ArmFits<Site, D, F>
    ? true
    : false
  : never
type Decision = typeof skip | Refusal<unknown> | Emission<unknown, unknown>
type DecisionOk<Site, D, O, R, Pass, Res> =
  Proved<Site, Plainly<D, Res>> extends true
    ? true
    : IsNever<Site, D> extends true
      ? false
      : IsAny<Site, Res> extends true
        ? DataOk<Site, D, Res>
        : ArmsOk<Site, D, Res, ArmOk<Site, D, O, R, Pass, Res>>
type ArmsOk<Site, D, Res, A> =
  Proved<Site, A> extends true
    ? true
    : Fits<Site, false, A> extends true
      ? false
      : Fits<Site, Exclude<Res, Decision>, D>
type ArmOk<Site, D, O, R, Pass, Res> = Res extends typeof skip
  ? [Pass] extends [never]
    ? false
    : true
  : Res extends Refusal<infer Reason>
    ? Fits<Site, Reason, R>
    : Res extends Emission<infer Data, infer Out>
      ? Fits<Site, Out, O> extends true
        ? DataOk<Site, D, Data>
        : false
      : DataOk<Site, D, Res>

/**
 * A signal carries a value only into a declared destination. The data of a row without a declaration is
 * `inferred` from the routes that lead there, or `supplied` by the contract of the machine.
 */
type Mode = "trusted" | "parsed" | "empty" | "inferred" | "supplied"
export type Entry<D, Marked extends Mode> = readonly [data: D, marked: Marked]
export type Expected<A> = A extends Entry<infer D, Mode> ? D : never
export type Accepts<A, Payload, Site> =
  A extends Entry<infer D, infer Marked>
    ? Marked extends "empty"
      ? BareData<Site, D>
      : Marked extends "parsed"
        ? Fits<Site, Payload, D>
        : DataOk<Site, D, Payload>
    : false

type BranchOk<Map, F extends string, From, Event, O, R, C, Pass, Delivery = "value"> = C extends
  | string
  | Direct<string | null>
  ? [Pass] extends [never]
    ? Target<C, F> extends infer K extends keyof Map
      ? Delivery extends "signal"
        ? Map[K] extends Entry<unknown, "inferred" | "supplied">
          ? Accepts<Map[K], undefined, C>
          : Accepts<Map[K], Event, C>
        : Accepts<Map[K], Event, C>
      : false
    : false
  : Takes<C, From, Event> extends Computed<infer K extends string | null, infer Res>
    ? [string | null] extends [K]
      ? false
      : (K extends null ? F : K) extends infer Dest
        ? Dest extends keyof Map
          ? Waits<C, Map[Dest] extends Entry<unknown, "inferred"> ? Ready<Res> : true> extends true
            ? false
            : DecisionOk<C, Expected<Map[Dest]>, O, R, Pass, Res>
          : false
        : false
    : false
type Computed<K extends string | null, D> = {
  readonly to: K
  readonly map: (...args: never[]) => D
}
/** Route C when its mapper takes From and Event. Otherwise a route to string | null, which no edge has. */
type Takes<C, From, Event> = [C, C] extends [
  unknown,
  (infer R extends Route<From, Event, string | null, unknown>) | {},
]
  ? R
  : never

export type ChoiceOk<Map, F extends string, From, Event, O, R, C, Delivery = "value"> = All<
  C extends unknown
    ? C extends string | { readonly to: string | null }
      ? BranchOk<Map, F, From, Event, O, R, C, never, Delivery>
      : C extends readonly [...infer Init, infer Last]
        ? | BranchOk<Map, F, From, Event, O, R, Init[number], typeof skip, Delivery>
          | BranchOk<Map, F, From, Event, O, R, Last, never, Delivery>
        : false
    : never
>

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
      ? Silent<B, D> extends true
        ? never
        : [B, { data: D | Emission<never, never> }] extends [
              unknown,
              {
                data: { [decision]: (...args: never[]) => { outputs: readonly (infer O)[] } } | Any
              },
            ]
          ? O
          : never
      : never
    : never
export type Reasons<C> =
  One<C> extends infer B
    ? B extends { map: (...args: never[]) => infer D }
      ? Silent<B, D> extends true
        ? never
        : [B, { data: D | Refusal<never> }] extends [
              unknown,
              { data: { [decision]: () => { status: "refused"; reason: infer R } } | Any },
            ]
          ? R
          : never
      : never
    : never
/** Whether a mapper returns a promise. An open T might, so it is not refused for it. */
type Waits<Site, A> =
  Proved<Site, A> extends true ? false : Fits<Site, false, A> extends true ? true : false
/**
 * Whether result D is never a promise, which a mapper cannot wait for. An inferred state would take its
 * type from it, so only a state that declares a promise stores one.
 */
type Ready<D> = 0 extends 1 & D ? true : D extends PromiseLike<unknown> ? false : true
/** Whether result D is unknown or any, which declares nothing. Stores asks the first question too. */
type Silent<Site, D> = IsKnown<Site, D> extends true ? false : IsUnknown<Site, D>
// Everything but the name unknown, which would swallow the rest of a union.
type Any = {} | null | undefined
export type { BareData, Behaves, BranchOk, DataOk, Keys, One }
