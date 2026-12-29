declare const process: { env: { NODE_ENV?: string } }

// A browser bundler can replace process.env.NODE_ENV without defining process.
// Probe that exact expression so a raw ESM import still defaults to production.
export const rawBrowser = /* @__PURE__ */ (() => {
  try {
    void process.env.NODE_ENV
    return false
  } catch {
    return true
  }
})()

export const cancelled = /* @__PURE__ */ Object.freeze({ status: "cancelled" })
export const stopped = /* @__PURE__ */ Object.freeze({ status: "stopped" })

// An object whose prototype is null itself takes more memory and is slow to fill. One below it does not,
// and inherits as little.
export const bare = /* @__PURE__ */ Object.freeze(/* @__PURE__ */ Object.create(null))

/** A reply that fails validation has no direct caller to handle its refusal. */
export const fault = Symbol()
export type Status = { readonly status: string }
export type Receipt = (step: Status) => Status
export function deferred(receipt: Receipt) {
  let complete!: (outcome: (Status & Record<string, unknown>) | Promise<Status>) => void
  const promise = new Promise<Status>((resolve) => {
    // A shared activation already produces a receipt. Resolve new outcomes
    // directly so observing a task doesn't cost an extra promise turn.
    complete = (result) => resolve(result instanceof Promise ? result : receipt(result))
  })
  return { promise, complete }
}

export function invalid(message: string): never {
  throw new TypeError(message)
}

const proto = Object.getPrototypeOf
export function plain(value: unknown): value is Record<PropertyKey, unknown> {
  return !!value && typeof value === "object" && !(proto(value) && proto(proto(value)))
}

/** A compile error whose missing property is the message. */
export type Problem<M extends string> = { readonly [K in M]: never }
/** One problem for each message, so that an error prints them apart. */
export type Say<M extends string> = M extends string ? Problem<M> : never
// Expand the allowed names to literal strings without printing the machine.
type ExpectedNames<Allowed extends string> = [Allowed] extends [never]
  ? unknown
  : { readonly expected: { [N in Allowed]: N }[Allowed] }
type UnknownName<Kind extends string, K> = K extends string
  ? `Unknown ${Kind} '${K}'`
  : `Expected a string name for the ${Kind}`
// Point at the value when possible. An any value would accept the
// diagnostic and undefined would reduce the intersection to never. Report
// those keys on the surrounding object instead.
export type CheckNames<C, Kind extends string, Allowed extends string> = [keyof C] extends [Allowed]
  ? unknown
  : {
      readonly [
        K in Exclude<keyof C, Allowed> as undefined extends C[K] ? UnknownName<Kind, K> : K
      ]: undefined extends C[K] ? never : Problem<UnknownName<Kind, K>> & ExpectedNames<Allowed>
    }
/** One committed state: its name, and the data stored for it. */
export type Snapshot = {
  readonly state: string
  readonly data?: unknown
  readonly history?: Readonly<Record<string, Snapshot | undefined>>
}
/** One message for a machine: its name, and the data it carries. */
export type Event = { readonly type: string; readonly data?: unknown }
/**
 * True when F is assignable to D, and boolean when it is not.
 *
 * A machine can store the type parameter T of the function around it. TypeScript does not answer
 * `T extends X` while T is open, and a type built on that question never settles. Inference always
 * answers: a candidate that misses its constraint is replaced by the constraint. It also reads what
 * T extends, which a conditional type ignores.
 *
 * Site is the name, cell or table that asks. TypeScript would answer for our own type parameters
 * too, once for every table. While Site is still one of them, the question waits.
 */
export type Fits<Site, F, D> = [Site, Fit<F, true>] extends [
  unknown,
  (infer A extends Fit<D, boolean>) | {},
]
  ? A["fits"]
  : never
interface Fit<out V, out B> {
  readonly value: V
  readonly fits: B
}
/** Whether the answer Q is true. False and an answer that an open T holds back both count as no. */
export type Proved<Site, Q> = [Site, Fit<Q, true>] extends [
  unknown,
  (infer A extends Fit<true, boolean>) | {},
]
  ? A["fits"]
  : never
interface Box<out V> {
  readonly value: V
}
/**
 * Whether every answer in the union A is true. TypeScript reads a type written inside a tuple again
 * with T as any, so pass an answer on as a type argument.
 */
export type All<A> = [A] extends [true] ? true : false
/**
 * Whether the answer Q about V is true. An open T gets a definite no, for half of what the
 * inference above costs.
 *
 * Before TypeScript holds an answer back, it tries its wildcard in place of T. The wildcard turns a
 * conditional type into itself, and 0 extends it. V never gives 0, and any gives both 1 and 2.
 */
export type Surely<Site, V, Q> = [
  Site,
  Box<[0] extends [V extends never ? 1 : 2] ? false : Q>,
] extends [unknown, Box<true>]
  ? true
  : false
// The next three ask it in place, with a test that the wildcard passes and never, void and a type of
// its own fail. Every machine asks them often.
/** Whether V is never. */
export type IsNever<Site, V> = [
  Site,
  Box<[0] extends [V] ? false : [V] extends [never] ? true : false>,
] extends [unknown, Box<true>]
  ? true
  : false
/** Whether D holds nothing. Unknown and any may hold a value. */
export type IsVoid<Site, D> = [
  Site,
  Box<[0] extends [D] ? false : [D] extends [void] ? true : false>,
] extends [unknown, Box<true>]
  ? true
  : false
/** Whether V is a type of its own: not unknown, any or an open T. */
export type IsKnown<Site, V> = [Site, Box<[unknown] extends [V] ? false : true>] extends [
  unknown,
  Box<true>,
]
  ? true
  : false
export type IsAny<Site, V> = Surely<Site, V, 0 extends 1 & V ? true : false>
/** Whether V is unknown or any. */
export type IsUnknown<Site, V> = Surely<Site, V, unknown extends V ? true : false>
/** Whether D always holds a value, may hold one, or never does. An open T always does. */
export type Holds<Site, D> = [
  Site,
  Box<[undefined] extends [D] ? false : [D] extends [never] ? false : true>,
] extends [unknown, Box<true>]
  ? "some"
  : IsVoid<Site, D> extends true
    ? "none"
    : Surely<Site, D, undefined extends D ? true : false> extends true
      ? "maybe"
      : "some"
export type StateAt<K extends string, D, H = Holds<K, D>> = H extends "some"
  ? { readonly state: K; readonly data: D }
  : H extends "maybe"
    ? { readonly state: K; readonly data?: D }
    : { readonly state: K; readonly data?: undefined }
export type EventAt<K extends string, D, H = Holds<K, D>> = H extends "some"
  ? { readonly type: K; readonly data: D }
  : H extends "maybe"
    ? { readonly type: K; readonly data?: D }
    : { readonly type: K; readonly data?: undefined }
declare const veto: unique symbol
/** An event that a sibling region can refuse with R. */
export type Vetoed<R> = { readonly [veto]?: readonly [R] }
export type VetoOf<E> = typeof veto extends keyof E
  ? { readonly status: "refused"; readonly reason: Extract<E[typeof veto], readonly unknown[]>[0] }
  : never
export type Variant<S extends Snapshot, K extends string> = Extract<S, { readonly state: K }>
export type Named<E extends Event, K extends string> = Extract<E, { readonly type: K }>
/** A state or event without data can be written as its name. */
export type Input<U extends Snapshot | Event> = U | Bare<U>
export type Bare<U extends Snapshot | Event> = U extends unknown
  ? Holds<U, U["data"]> extends "some"
    ? never
    : U extends { readonly state: infer K extends string }
      ? K
      : U extends { readonly type: infer K extends string }
        ? K
        : never
  : never
/** Data is required unless the event carries none, or may be undefined. */
export type Args<E extends Event, D = E["data"], H = Holds<E["type"], D>> = H extends "some"
  ? [data: D]
  : H extends "maybe"
    ? [data?: D]
    : []
export type Accepted<S extends Snapshot, O> = S extends unknown
  ? S & {
      readonly status: "accepted"
      readonly kind: "enter" | "stay"
      readonly outputs: readonly O[]
    }
  : never

export type Step<S extends Snapshot, O = never, R = never> =
  | Accepted<S, O>
  | (IsNever<S, R> extends true ? never : { readonly status: "refused"; readonly reason: R })
  | { readonly status: "ignored" }

export type Transition<S extends Snapshot, E extends Event, O = never, R = never> = {
  readonly prev: S
  readonly event: E
  readonly step: Step<S, O, R>
}

export type Edge<S extends Snapshot, E extends Event> = {
  readonly automatic?: true
  readonly kind: "enter" | "stay"
  readonly from: S["state"]
  readonly event: E["type"]
  readonly to: S["state"]
}

export const trail = Symbol()
export const bind = Symbol()
export const runtime = Symbol()
export const startup = Symbol()
export type Path = {
  [trail]?: { path: Edge<Snapshot, Event>[]; kind: Edge<Snapshot, Event>["kind"] }
}
export type Entry<S> = S & Path

/** Reject union arguments where a single literal name is required for sound narrowing. */
export type Single<K, All = K> = K extends unknown ? ([All] extends [K] ? K : never) : never

export type Bind = (
  state: Snapshot,
  options: {
    send: (event: Event, routes?: readonly import("./graph.js").Target[]) => unknown
    internal?: ReadonlySet<string>
  },
) => object

export interface Model<S extends Snapshot, E extends Event, out O = never, out R = never> {
  readonly initial: S
  readonly [startup]?: () => Entry<S>
  readonly states: readonly S["state"][]
  readonly edges: readonly Edge<S, E>[]
  readonly attempt: (state: Input<S>, event: Input<E>) => Step<S, O, R>
}

export interface Readable<out S extends Snapshot> {
  readonly get: () => S
  readonly subscribe: (listener: (state: S) => void) => () => void
}

declare const accepts: unique symbol
/** An actor's methods take each event apart, so its type keeps the whole union here for EventOf. */
export interface Receiver<in E> {
  readonly [accepts]?: (event: E) => void
}

/** The events that only the machine sends. Its first actor makes the set, and the others share it. */
export function internals(model: {
  readonly internal: readonly string[]
  readonly [runtime]: { internal?: ReadonlySet<string> }
}) {
  return (model[runtime].internal ??= new Set(model.internal))
}

/** Undefined data stays absent, so a state without data compares equal to its bare record. */
export function snapshot<S extends Snapshot>(input: S | string): S {
  if (typeof input === "string") return { state: input } as S
  const { state, data, history } = input
  return { state, ...(data !== undefined && { data }), ...(history && { history }) } as S
}

export function message(type: string, data?: unknown): Event {
  return data === undefined ? { type } : { type, data }
}

/** An event can be written as its name, followed by its data. */
export function toEvent<E extends Event>(input: E | string, data?: unknown): E {
  return typeof input === "string" ? (message(input, data) as E) : input
}

export function membership(names: readonly string[]) {
  return Object.freeze({
    names: Object.freeze(names),
    matches: ({ state }: Snapshot) => names.includes(state),
  })
}

export type StateOf<M> =
  M extends Readable<infer S>
    ? S
    : M extends { readonly attempt: (state: infer S, event: never) => unknown }
      ? Extract<S, Snapshot>
      : never
export type EventOf<M> = M extends Readable<Snapshot> & Receiver<infer E>
  ? Extract<E, Event>
  : M extends { readonly attempt: (state: never, event: infer E) => unknown }
    ? Extract<E, Event>
    : never
type Outcome<M> = M extends { readonly attempt: (...args: never[]) => infer T } ? T : never
export type OutputOf<M> =
  Extract<Outcome<M>, { status: "accepted" }> extends { outputs: readonly (infer O)[] } ? O : never
type Reason<T> = T extends { readonly status: "refused"; readonly reason: infer R } ? R : never
export type ReasonOf<M> = Reason<Outcome<M>>

/** Fields that every member of a union has, and that tell the members apart by a finite set of strings. */
export type Discriminant<V> = [V] extends [object]
  ? // A list has no such field. Skip its methods, which are many.
    [V] extends [{ readonly length: infer N }]
    ? number extends N
      ? never
      : Tag<V>
    : Tag<V>
  : never
type Tag<V> = {
  [K in keyof V & string]: [V[K]] extends [string]
    ? {} extends Record<V[K], 1>
      ? never
      : K
    : never
}[keyof V & string]
export type Case<V, By, K> = V extends unknown
  ? By extends keyof V
    ? K extends V[By]
      ? V & { readonly [P in By]: K }
      : never
    : never
  : never
type Label<V, By> = V extends unknown ? (By extends keyof V ? V[By] & string : never) : never
type Handler = (value: never) => unknown
type Choice<V, A> = {
  [By in Discriminant<V>]: {
    readonly by: By
    readonly match: { readonly [K in Label<V, By>]: (value: Case<V, By, K>) => unknown } & {
      readonly [K in Exclude<keyof A, Label<V, By>>]: never
    }
  }
}[Discriminant<V>]

/** Handle every member of your own union. `by` names the field that tells them apart. */
export function match<V extends object, const A extends object>(
  value: V,
  { by, match }: { readonly by: Discriminant<V>; readonly match: A } & Choice<V, A>,
): ReturnType<Extract<A[keyof A], Handler>> {
  const label = value[by] as string
  if (!Object.hasOwn(match, label)) throw new TypeError(`Missing handler for "${label}"`)
  return (match as Record<string, (value: V) => never>)[label]!(value)
}
