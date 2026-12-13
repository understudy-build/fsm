import type { after, task, Table, CheckActivity, Rows, Replies } from "./activity.js"
import {
  shape,
  to,
  type Body,
  type Check,
  type Decisions,
  type Outputs,
  type Reasons,
  type Route,
} from "./edge.js"
import type { Machine } from "./machine.js"
import type { Tagged, Input, Cases } from "./model.js"

type Slot = "string" | "number" | "boolean" | Field<unknown>
export type Field<T> = { readonly kind: "field"; readonly type?: T }
/** A type witness. External data still needs decoding at its boundary. */
export function field<T>(): Field<T> {
  return { kind: "field" }
}
type Value<X> = X extends "string"
  ? string
  : X extends "number"
    ? number
    : X extends "boolean"
      ? boolean
      : X extends Field<infer V>
        ? V
        : never
type Shape = Record<string, Slot>
type Problem<M extends string> = { readonly [K in M]: never }
type FieldNames<D> = {
  [K in keyof D & string]: K extends "" | "?" | "_tag" | "_tag?" | `${string}??`
    ? Problem<`Invalid state field "${K}"`>
    : K extends `${infer Key}?`
      ? Key extends keyof D
        ? Problem<`Duplicate field "${Key}"`>
        : unknown
      : unknown
}
type Data<D> = { readonly [K in keyof D as K extends `${string}?` ? never : K]: Value<D[K]> } & {
  readonly [K in keyof D as K extends `${infer Key}?` ? Key : never]?: Value<D[K]>
}
type Label<V> = V extends string ? V : V extends Tagged ? V["_tag"] : never
type Branch<S, E> = string | Route<S, E, string | null, Body>
type Choice<S, E> = Branch<S, E> | readonly Branch<S, E>[]
type Operation<S, V> = {
  readonly input?: keyof S & string
  readonly fail: Choice<S, unknown>
  readonly onUnsubscribe?: "finish" | "cancel"
} & (
  | { readonly done: Choice<S, V>; readonly match?: never }
  | ([V] extends [string | Tagged]
      ? {
          readonly done?: never
          readonly match: { [K in Label<V>]: Choice<S, Extract<V, K | { _tag: K }>> }
        }
      : never)
)
declare const response: unique symbol
/** Type-only link between a reusable request, its enclosing row and its reply. */
export type Request<S, V> = { readonly [response]: (state: S) => V }
// Infer public payloads from callback annotations or shapes. The graph checks
// the precise function signatures once all occurrences of an event are known.
type Handler<S> = string | { readonly to: string | null; map(state: S, event: unknown): Body }
type Local<S> = {
  readonly [event: string]: Handler<S> | readonly Handler<S>[]
  readonly [after]?: readonly [ms: number, transition: Choice<S, void>]
  readonly [task]?: Operation<S, void> | Request<S, unknown>
}
export type Project<S = Record<string, unknown>> = (input: Tagged) => S
export type StateRow<S> = { readonly [shape]: Project<S> }
export type State<S> = StateRow<S> & {
  <const R extends Local<S>>(row: R): R & StateRow<S>
  /** Define a transition shared by rows with these source fields. */
  readonly to: <const K extends string, const D>(
    target: K,
    map: (state: S) => D,
  ) => Route<S, unknown, K, D>
}

/** Type the resolved value once. A task inherits its input from the enclosing state. */
export function request<V>(): <S, const R extends Operation<S, V>>(spec: R) => R & Request<S, V>
export function request(): unknown {
  return (spec: object) => spec
}

/** Declare the fields once. Reuse the resulting function for every row of this shape. */
export function state<const D extends Shape>(fields: D & FieldNames<D>): State<Data<D>>
export function state(fields: Shape): unknown {
  const entries = Object.entries(fields).map(([field, type]) => ({
    key: field.endsWith("?") ? field.slice(0, -1) : field,
    optional: field.endsWith("?"),
    type,
  }))
  const keys = new Set<string>()
  for (const { key } of entries) {
    if (!key || key.endsWith("?") || key === "_tag" || keys.has(key))
      throw new TypeError(`Invalid or duplicate field "${key}"`)
    keys.add(key)
  }
  function project(input: Tagged) {
    const data: Record<string, unknown> = Object.create(null)
    for (const { key, optional, type } of entries) {
      if (!Object.hasOwn(input, key)) {
        if (optional) continue
        throw new TypeError(`Missing "${key}" on "${input._tag}"`)
      }
      const value = (input as Record<string, unknown>)[key]
      if (optional && value === undefined) continue
      if (typeof type === "string" && typeof value !== type)
        throw new TypeError(`Expected "${key}" on "${input._tag}" to be ${type}`)
      data[key] = value
    }
    return data
  }
  return Object.assign((row: object) => ({ ...row, [shape]: project }), { to, [shape]: project })
}

export type Definition = Record<string, object>
type Fields<R> = R extends StateRow<infer S> ? S : void
type Result<R> = R extends { [task]: Request<infer _S, infer V> } ? V : void
type States<T> = Cases<{ [K in keyof T]: Fields<T[K]> }>
export type Fallbacks<T, S = States<T>> = {
  readonly [event: string]: Handler<S> | readonly Handler<S>[]
  readonly [activity: symbol]: never
}
type Tasks<T> = { [K in keyof T as T[K] extends { [task]: unknown } ? K : never]: Result<T[K]> }
type Keys<T> = T extends unknown ? keyof T & string : never
type EventData<T, C> = C extends readonly (infer B)[]
  ? EventData<T, B>
  : C extends keyof T & string
    ? Fields<T[C]>
    : C extends Route<infer _S, infer E, infer _K, infer _D>
      ? E extends object
        ? E
        : never
      : never
type Site<T, R, J> = R extends unknown ? (J extends keyof R ? EventData<T, R[J]> : never) : never
type Payload<E> = [E] extends [never] ? void : E
type Inputs<T, R = T[keyof T]> = { [K in Keys<R>]: Payload<Site<T, R, K>> }
type Public<T> = Cases<Inputs<T>>

// TypeScript defers checking a row callback until it has inferred the direct rows.
// Drop the still-unknown rows before taking the union, or unknown absorbs every input.
type Known<T> = { [F in keyof T]: T[F] extends object ? T[F] : never }[keyof T]
type Shared<S, E> = {
  [K in keyof E as E[K] extends void ? never : K]?: Choice<S, E[K]>
}
type On<A> = <S, const R extends Local<NoInfer<S>>>(
  state: State<S>,
  events: R & Shared<NoInfer<S>, Inputs<A, Known<A>>>,
) => R & StateRow<S>
type Factory<A> = (on: On<NoInfer<A>>) => object
export type Context<A> = { [F in keyof A]: A[F] & (object | Factory<A>) }
export type Resolve<T, A> = {
  [F in keyof T]: T[F] extends StateRow<unknown>
    ? T[F]
    : T[F] extends Factory<A>
      ? ReturnType<T[F]>
      : T[F]
}

// A bare public edge takes its fields from the caller. A private outcome carries them from the source.
type InputEdge<T, C> = C extends readonly unknown[]
  ? { [K in keyof C]: InputEdge<T, C[K]> }
  : C extends keyof T & string
    ? Fields<T[C]> extends void
      ? C
      : Route<unknown, Fields<T[C]>, C, Fields<T[C]>>
    : C
type Carried<T, C> = C extends readonly unknown[]
  ? { [K in keyof C]: Carried<T, C[K]> }
  : C extends keyof T & string
    ? Fields<T[C]> extends void
      ? C
      : Route<Fields<T[C]>, unknown, C, Fields<T[C]>>
    : C
type TaskRoutes<T, O> = {
  [J in keyof O as Exclude<J, typeof response>]: J extends "match"
    ? { [K in keyof O[J]]: Carried<T, O[J][K]> }
    : J extends "done" | "fail"
      ? Carried<T, O[J]>
      : O[J]
}
type Normal<T> = {
  [F in keyof T]: {
    [J in keyof T[F] as Exclude<J, typeof shape>]: J extends typeof task
      ? TaskRoutes<T, T[F][J]>
      : J extends typeof after
        ? T[F][J] extends readonly [infer Ms, infer C]
          ? readonly [Ms, Carried<T, C>]
          : T[F][J]
        : InputEdge<T, T[F][J]>
  }
}
// A row can only produce its own state or a destination named on one of its edges.
// Restrict the checker to this neighborhood to avoid a quadratic union on sparse graphs.
type Destinations<Row> = { [J in keyof Row]: Targets<Choices<J, Row[J]>> }[keyof Row]
type Neighbors<T, F extends keyof T, Row> = States<Pick<T, F | (Destinations<Row> & keyof T)>>
type ExpectedRow<S extends Tagged, E extends Tagged, F, A> = Table<S, E, Tagged, unknown, A>[F &
  S["_tag"]]
type Expected<T, R = Normal<T>> = {
  [F in keyof T & keyof R & string]: ExpectedRow<Neighbors<T, F, R[F]>, Public<T>, F, Tasks<T>> & {
    [J in keyof R[F]]: J extends string
      ? Check<Neighbors<T, F, R[F]>, R[F][J], F>
      : CheckActivity<Neighbors<T, F, R[F]>, F, J, R[F][J], Tasks<T>>
  }
} & Record<Extract<Public<T>["_tag"], Replies<R, Tasks<T>>["_tag"]>, never>
type Location<F extends string, J> = J extends string
  ? `${F}.${J}`
  : J extends typeof task
    ? `${F} task`
    : J extends typeof after
      ? `${F} deadline`
      : F
type Targets<C> = C extends readonly (infer B)[]
  ? Targets<B>
  : C extends string
    ? C
    : C extends { to: infer K extends string }
      ? K
      : never
type Choices<J, C> = J extends typeof task
  ? C extends { fail: infer X }
    ? X | (C extends { done: infer D } ? D : C extends { match: infer M } ? M[keyof M] : never)
    : never
  : J extends typeof after
    ? C extends readonly [number, infer N]
      ? N
      : never
    : C
type Explain<
  T,
  F extends string,
  J,
  C,
  Where extends string = Location<F, J>,
  Missing = Exclude<Targets<Choices<J, C>>, keyof T>,
> = [Missing] extends [never]
  ? J extends string
    ? J extends Replies<Normal<T>, Tasks<T>>["_tag"]
      ? Problem<`Private outcome "${J}" cannot be an event`>
      : C extends string
        ? Problem<`Conflicting input for "${J}" at ${Where}`>
        : Problem<`Check input and destination fields at ${Where}`>
    : Problem<`Check results and destination fields at ${Where}`>
  : Problem<`Unknown destination "${Missing & string}" at ${Where}`>

// Defer the graph-wide checks until the local callbacks have been inferred.
// Only annotate invalid cells, preserving the context of every valid sibling.
type Diagnose<T, N = Normal<T>, E = Expected<T>> = {
  [F in keyof T & keyof N & keyof E & string]: {
    [J in keyof N[F]]: J extends keyof E[F]
      ? N[F][J] extends E[F][J]
        ? J extends Replies<Normal<T>, Tasks<T>>["_tag"]
          ? Problem<`Private outcome "${J & string}" cannot be an event`>
          : unknown
        : Explain<T, F, J, N[F][J]>
      : Problem<`Unknown field at ${F}`>
  }
}
export type InvalidRows<T> = {
  [
    F in keyof T as T[F] extends ((...args: never[]) => unknown) | readonly unknown[] ? F : never
  ]: Problem<"Expected an event table. Call the state builder with its events">
}
export type Valid<T> = keyof InvalidRows<T> extends never
  ? Normal<T> extends Expected<T>
    ? unknown
    : Diagnose<T>
  : InvalidRows<T>
export type Inferred<T, I> = Machine<
  States<T>,
  Public<T> | Replies<Normal<T>, Tasks<T>>,
  Outputs<Decisions<Rows<Normal<T>>>>,
  Reasons<Decisions<Rows<Normal<T>>>>,
  Normal<T>,
  I,
  Replies<Normal<T>, Tasks<T>>["_tag"]
>
export type Start<T> = Input<States<T>>
