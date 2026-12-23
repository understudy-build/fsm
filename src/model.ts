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

export type Status = { readonly status: string }
export function deferred() {
  let complete!: (outcome: (Status & Record<string, unknown>) | Promise<Status>) => void
  const promise = new Promise<Status>((resolve) => {
    complete = resolve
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
/** One committed state: its name, and the data stored for it. */
export type Snapshot = {
  readonly state: string
  readonly data?: unknown
  readonly history?: Readonly<Record<string, Snapshot | undefined>>
}
/** One message for a machine: its name, and the data it carries. */
export type Event = { readonly type: string; readonly data?: unknown }
// Test for unknown first. It also catches any, which would otherwise pass for void.
export type IsVoid<D> = unknown extends D ? false : [D] extends [void] ? true : false
export type StateAt<K extends string, D> =
  IsVoid<D> extends true
    ? { readonly state: K; readonly data?: undefined }
    : undefined extends D
      ? { readonly state: K; readonly data?: D }
      : { readonly state: K; readonly data: D }
export type EventAt<K extends string, D> =
  IsVoid<D> extends true
    ? { readonly type: K; readonly data?: undefined }
    : undefined extends D
      ? { readonly type: K; readonly data?: D }
      : { readonly type: K; readonly data: D }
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
  ? undefined extends U["data"]
    ? U extends { readonly state: infer K extends string }
      ? K
      : U extends { readonly type: infer K extends string }
        ? K
        : never
    : never
  : never
/** Data is required unless the event carries none, or may be undefined. */
export type Args<E extends Event, D = E["data"]> = unknown extends D
  ? [data?: D]
  : [D] extends [undefined]
    ? []
    : undefined extends D
      ? [data?: D]
      : [data: D]
export type Accepted<S extends Snapshot, O> = S extends unknown
  ? S & {
      readonly status: "accepted"
      readonly kind: "enter" | "stay"
      readonly outputs: readonly O[]
    }
  : never

export type Step<S extends Snapshot, O = never, R = never> =
  | Accepted<S, O>
  | ([R] extends [never] ? never : { readonly status: "refused"; readonly reason: R })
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
export type Path = { [trail]?: { path: Edge<Snapshot, Event>[]; kind: Edge<Snapshot, Event>["kind"] } }
export type Entry<S> = S & Path

/** Reject union arguments where a single literal name is required for sound narrowing. */
export type Single<K, All = K> = K extends unknown ? ([All] extends [K] ? K : never) : never

export type Bind = (
  state: Snapshot,
  options: {
    send: (event: Event, routes?: readonly import("./graph.js").Target[]) => unknown
    internal?: Set<string>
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
  [K in keyof V & string]: [V[K]] extends [string] ? ({} extends Record<V[K], 1> ? never : K) : never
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
