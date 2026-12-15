import type { Rule, Flow } from "./automatic.js"
import { expand, choices, type Target } from "./graph.js"
import { manage } from "./lifetime.js"
import type { History } from "./scope.js"
import type { Handles } from "./tree.js"
import {
  schedule,
  type Runner,
  type Lifetime as Owner,
  type Launch,
  type Control,
  type Task,
} from "./work.js"
import {
  decision,
  shape,
  skip,
  type Body,
  type ChoiceOf,
  type ChoiceOk,
  type Keys as UnionKeys,
  type Mapped,
  type One,
  type Route,
  type Reasons,
} from "./edge.js"
import { invalid, type StateOf, type Tagged, type Untagged, type Variant } from "./model.js"
import type { Child, Join, Completions, Results } from "./child.js"
import type { Shape } from "./author.js"

type Lifetime = "cancel" | "finish"
type Label<V> = V extends string ? V : V extends Tagged ? V["_tag"] : never
export type Branch<S, E> = string | Route<S, E, string | null, Body>
export type Choice<S, E> = Branch<S, E> | readonly Branch<S, E>[]
export type Operation<S, V> = {
  readonly key?: (state: S) => unknown
  readonly input?: Exclude<keyof S & string, "_tag">
  readonly fail: Choice<S, unknown>
  readonly onUnsubscribe?: Lifetime
} & (
  | { readonly done: Choice<S, V>; readonly match?: never }
  | ([V] extends [string | Tagged]
      ? string extends Label<V>
        ? never
        : {
            readonly done?: never
            readonly match: { [K in Label<V>]: Choice<S, Extract<V, K | { _tag: K }>> }
          }
      : never)
)

declare const service: unique symbol
export type Provider<Spec> = { readonly [service]: Spec }
export type ProviderOf<J> = J extends { spec: Provider<infer P> } ? P : {}
type Failure<J> = J extends Provider<{ failure: infer E }> ? E : unknown

export interface Request<S, V, R = unknown> {
  readonly [expand]: (context: never) => void
  readonly kind: "task"
  readonly spec: R
  readonly result?: (source: S) => V
}
export interface Timer<C, S = never> {
  readonly [expand]: (context: never) => void
  readonly source?: (state: S) => void
  readonly kind: "timer"
  readonly next: C
}
export type Declaration = { readonly kind: "task" | "timer" | "child" | "join" | "when" }
export type Scheduled<S> = Request<S, unknown> | Timer<Choice<S, void>, S> | Rule<Choice<S, void>, S>
export type Handler<S> = string | { readonly to: string | null; map(state: S, event: unknown): Body }
export type Local<S> = Record<
  string,
  Handler<S> | readonly Handler<S>[] | Scheduled<S> | Child | Join | History
>
export type Table<S extends Tagged, E extends Tagged, O, R, D extends Tagged> = {
  readonly [F in S["_tag"]]: {
    readonly [T in E["_tag"]]?:
      | ChoiceOf<D, Variant<S, F>, Variant<E, T>, O, R>
      | S["_tag"]
      | Scheduled<Variant<S, F>>
  } & Local<Variant<S, F>>
}

type Success<T> = T extends { match: infer M } ? M[keyof M] : T extends { done: infer D } ? D : never
type OperationKeys = UnionKeys<Operation<never, never>> | typeof service
type Valid<Map, F extends string, From extends Tagged, C, V, O, R> =
  ChoiceOk<Map, F, From, V, O, R, C> extends true ? unknown : never
type Verify<Map, F extends string, From extends Tagged, J, V, O, R> = J extends { fail: infer X }
  ? [Exclude<keyof J, OperationKeys>] extends [never]
    ? ChoiceOk<Map, F, From, Failure<J>, O, R, X> extends true
      ? J extends { match: infer M }
        ? [Exclude<keyof M, Label<V>>] extends [never]
          ? [
              {
                [K in keyof M]: ChoiceOk<Map, F, From, Extract<V, K | { _tag: K }>, O, R, M[K]>
              }[keyof M],
            ] extends [true]
            ? unknown
            : {
                match: {
                  [K in keyof M]: Valid<Map, F, From, M[K], Extract<V, K | { _tag: K }>, O, R>
                }
              }
          : { match: Record<Exclude<keyof M, Label<V>>, never> }
        : Valid<Map, F, From, Success<J>, V, O, R>
      : never
    : Record<Exclude<keyof J, OperationKeys>, never>
  : never
export type CheckActivity<Map, F extends string, From extends Tagged, C, O, R> =
  C extends Request<From, infer V, infer J>
    ? Verify<Map, F, From, J, V, O, R> extends infer E
      ? unknown extends E
        ? unknown
        : { spec: E }
      : never
    : C extends Timer<infer D, From> | Rule<infer D, From>
      ? Valid<Map, F, From, D, void, O, R>
      : never

export type CellValues<T> = T[keyof T] extends infer R
  ? R extends unknown
    ? R[keyof R & string]
    : never
  : never
type HasDecl<Row> = Row extends unknown ? Extract<Row[keyof Row & string], Declaration> : never

export type Keys<Row, Kind extends string> = [
  Extract<Row[keyof Row & string], { readonly kind: Kind }>,
] extends [never]
  ? never
  : {
      [K in keyof Row & string]: Row[K] extends { readonly kind: Kind } ? K : never
    }[keyof Row & string]
export type RowEventKeys<Row> = [HasDecl<Row>] extends [never]
  ? keyof Row & string
  : { [K in keyof Row & string]: Row[K] extends Declaration ? never : K }[keyof Row & string]
export type Names<T, Kind extends string = "task"> = [
  Extract<CellValues<T>, { readonly kind: Kind }>,
] extends [never]
  ? never
  : { [F in keyof T]: Keys<T[F], Kind> }[keyof T]
export type Source<T, N> = {
  [F in keyof T & string]: N extends Keys<T[F], "task"> ? F : never
}[keyof T & string]
export type Service<T, N> = T[Source<T, N>][N & keyof T[Source<T, N>]]
type SuccessEvent<N extends string, V> = { readonly _tag: `${N}.done` } & ([V] extends [void]
  ? unknown
  : { readonly value: V })
export type RowReplies<Row> = [Extract<Row[keyof Row & string], Declaration>] extends [never]
  ? never
  : {
      [K in keyof Row & string]: Row[K] extends Declaration
        ? Row[K] extends { readonly kind: "when" }
          ? { readonly _tag: `${K}.when` }
          : Row[K] extends { readonly kind: "timer" }
            ? { readonly _tag: `${K}.after` }
            : Row[K] extends Request<infer _S, infer V, infer J>
              ? SuccessEvent<K, V> | { readonly _tag: `${K}.fail`; readonly error: Failure<J> }
              : Row[K] extends Child<infer M, infer D>
                ? {
                    [L in keyof D & string]: {
                      readonly _tag: `${K}.done.${L}`
                    } & Untagged<Extract<StateOf<M>, { _tag: L }>>
                  }[keyof D & string]
                : Row[K] extends Join<infer P, infer _D>
                  ? { readonly _tag: `${K}.done` } & Results<P>
                  : never
        : never
    }[keyof Row & string]
export type Replies<T> = [Extract<CellValues<T>, Declaration>] extends [never]
  ? never
  : { [F in keyof T]: RowReplies<T[F]> }[keyof T]
export type Manual<E, T> = Exclude<E, { readonly _tag: Replies<T>["_tag"] }>
type PublicRow<Row> = { [K in keyof Row as Row[K] extends Declaration ? never : K]: Row[K] }
type TaskReplies<R, N extends string = Keys<R, "task">> = [N] extends [never]
  ? unknown
  : {
      [K in N as `${K}.done`]: R[K & keyof R] extends { spec: infer J } ? Success<J> : never
    } & {
      [K in N as `${K}.fail`]: R[K & keyof R] extends { spec: { fail: infer X } } ? X : never
    }
type TimerReplies<R, N extends string = Keys<R, "timer">> = [N] extends [never]
  ? unknown
  : { [K in N as `${K}.after`]: R[K & keyof R] extends Timer<infer C> ? C : never }
type ChildReplies<R, C extends { event: Tagged; target: unknown } = Completions<R>> = [C] extends [
  never,
]
  ? unknown
  : { [E in C as E["event"]["_tag"]]: E["target"] }
type WhenReplies<R, N extends string = Keys<R, "when">> = [N] extends [never]
  ? unknown
  : { [K in N as `${K}.when`]?: R[K & keyof R] extends Rule<infer C> ? C : never }
export type RowOf<R> = [HasDecl<R>] extends [never]
  ? R
  : PublicRow<R> & ChildReplies<R> & TaskReplies<R> & TimerReplies<R> & WhenReplies<R>
export type RowAt<T, F> = F extends keyof T ? RowOf<T[F]> : never
type CellDecisions<C, IncludeWhen extends boolean> = C extends string
  ? never
  : C extends {
        readonly kind: "task"
        readonly spec: infer J
      }
    ? Mapped<One<Success<J> | (J extends { fail: infer X } ? X : never)>>
    : C extends { readonly kind: "timer"; readonly next: infer D }
      ? Mapped<One<D>>
      : C extends { readonly kind: "when"; readonly next: infer D }
        ? IncludeWhen extends true
          ? Mapped<One<D>>
          : never
        : Mapped<One<C>>
export type AllDecisions<T, IncludeWhen extends boolean> = CellDecisions<CellValues<T>, IncludeWhen>
// A rejected rule tries the next rule. Only dispatched edges can refuse the input.
export type Refusals<T> = Reasons<AllDecisions<T, false>>
export type Selected<Row, N, V, Fallback> = N extends keyof Row
  ? Row[N] extends { kind: "task"; spec: { match: infer M } }
    ? M[Label<V> & keyof M]
    : Fallback
  : Fallback
export type Select<Row, Event, Fallback> = Event extends {
  readonly _tag: `${infer N}.done`
  readonly value: infer V
}
  ? Selected<Row, N, V, Fallback>
  : Fallback

type Job = Owner & {
  readonly manage: typeof manage
  readonly bind: (options: Bindings) => Runner
  readonly name: string
  readonly key: ((state: Tagged) => unknown) | undefined
}
export type TaskPlan = Job & {
  readonly kind: "task"
  readonly release?: string
  readonly input: string | undefined
  readonly done: string
  readonly fail: string
  readonly onUnsubscribe: Lifetime
}
export type TimerPlan = Job & {
  readonly kind: "timer"
  readonly ms?: number
  readonly debounce?: true
  readonly event: string
}
export type ChildModel = { readonly plans: readonly Plan[]; readonly states: readonly string[] }
export type ChildPlan = {
  readonly members: readonly {
    readonly name: string
    readonly model: ChildModel
    readonly done: Readonly<Record<string, string>>
  }[]
  readonly keeps: (tag: string) => boolean
  readonly from: ReadonlySet<string>
  readonly kind: "child"
  readonly replies: readonly string[]
  readonly name: string
  readonly manage: typeof manage
  readonly bind: (options: Bindings) => Runner
}
export type Plan = TaskPlan | TimerPlan | ChildPlan

export type Outcome = Choice<Tagged, unknown>
export type Row = Record<string, Outcome | { [expand]: (context: Context) => void }> & {
  readonly [shape]?: Shape
}
type SuccessCases = { done: Outcome; match?: never } | { done?: never; match: Record<string, Outcome> }
type Entry = { event: string; owner?: object } & (
  | { choice: Outcome; field?: "value" | "error" | null; match?: never }
  | { field: "value"; match: Record<string, Outcome>; choice?: never }
)
export type Context = {
  flow: Flow
  route: (
    event: string,
    branches: readonly Target[],
  ) => (state: Tagged, event: Tagged) => import("./graph.js").Result
  scope?: ReadonlySet<string> | undefined
  state: string
  name: string
  timers: TimerPlan[]
  jobs: (TaskPlan | ChildPlan)[]
  replies: Map<string, object>
  states: Map<string, Row>
  resolve?: (name: string) => string
  source?: (state: Tagged) => Tagged
  add: (event: string, branches: readonly Target[]) => void
}

// A declaration owns its reply names. Lower them to ordinary routes here so
// pure machines never load service result matching or ownership checks.
export function reply(context: Context, entry: Entry) {
  const { replies, scope, states, resolve, source: leaf, state, add } = context
  const { event, field, choice, match } = entry
  const owner = entry.owner ?? scope ?? entry
  const prev = replies.get(event)
  if (prev && prev !== owner) invalid(`Duplicate activity "${event}"`)
  replies.set(event, owner)
  const cases = match ? Object.entries(match) : [[undefined, choice] as const]
  if (!cases.length) invalid(`No targets at ${state}.${event}`)
  add(
    event,
    cases.flatMap(([label, outcome]) =>
      choices(outcome, state + "." + event).map<Target>(({ to: dest, map: reduce }) => {
        const to = dest === null ? null : (resolve?.(dest) ?? dest)
        const fields = states.get(to ?? state)?.[shape]
        return {
          to,
          map(position, input) {
            const event = input as Tagged & { value?: unknown; error?: unknown }
            const arg = field === null ? undefined : field ? event[field] : event
            if (
              label !== undefined &&
              (arg && typeof arg === "object" && "_tag" in arg ? arg._tag : arg) !== label
            )
              return skip
            const source = leaf?.(position) ?? position
            if (reduce) return reduce(source, arg)
            if (!fields) return {}
            const data = fields.project
              ? fields.project(field === undefined ? event : source)
              : field === "value" && typeof choice === "string"
                ? (fields.result?.(arg) ?? arg)
                : {}
            // Only a mapper can make a decision. A structurally compatible
            // result (for example a record with a reason) is always data.
            if (data && typeof data === "object" && decision in data) {
              const { [decision]: _, ...payload } = data
              return payload
            }
            return data as Body
          },
        }
      }),
    ),
  )
}

// Every leaf registers its replies. The first one installs the shared runner.
function owner({ state, scope }: Context): Owner {
  return scope ? { keep: (tag) => scope.has(tag) } : { state }
}

// Missing optional fields select undefined, never a property on the prototype.
export function select(state: Tagged, input: string): unknown {
  return Object.hasOwn(state, input) ? (state as Record<string, unknown>)[input] : undefined
}

type Declare<V> = <S, const R extends Operation<S, V>>(spec: R) => Request<S, V, R>
/** A direct done destination can infer the result from its trusted fields. */
export function task<V>(): Declare<V>
export function task<S, const R extends Operation<S, void>>(spec: R): Request<S, never, R>
export function task(spec?: unknown): unknown {
  if (spec === undefined) return task
  if (
    !spec ||
    typeof spec !== "object" ||
    !Object.hasOwn(spec, "fail") ||
    Object.hasOwn(spec, "done") === Object.hasOwn(spec, "match")
  )
    invalid("Task needs fail and exactly one of done or match")
  return request(spec, { bind: bindTask })
}

export function request(spec: object, options: { bind: TaskPlan["bind"]; release?: true }) {
  const job = spec as {
    key?: (state: Tagged) => unknown
    input?: string
    fail: Outcome
    onUnsubscribe?: Lifetime
  } & SuccessCases
  return {
    kind: "task",
    spec,
    [expand](context: Context) {
      const { name, jobs } = context
      const {
        input,
        key = input === undefined ? undefined : (source: Tagged) => select(source, input),
      } = job
      const done = name + ".done",
        fail = name + ".fail"
      reply(context, {
        event: done,
        field: "value",
        ...(job.match ? { match: job.match } : { choice: job.done }),
      })
      reply(context, { event: fail, choice: job.fail, field: "error" })
      if (context.scope?.size) return
      jobs.push(
        Object.freeze({
          ...owner(context),
          name,
          kind: "task",
          manage,
          bind: options.bind,
          ...(options.release && { release: name + ".release" }),
          input,
          key,
          done,
          fail,
          onUnsubscribe: job.onUnsubscribe ?? "cancel",
        }),
      )
    },
  }
}

/** Start a deadline on entry. Leaving the state cancels it. */
export function after<S, const C extends Choice<S, void>>(ms: number, next: C): Timer<C, S>
export function after<S, const C extends Choice<S, void>>(
  ms: number,
  options: { key: (state: S) => unknown; next: C },
): Timer<C, S>
export function after(
  ms: number,
  options: Choice<Tagged, unknown> | { key: (state: Tagged) => unknown; next: Choice<Tagged, unknown> },
): unknown {
  const keyed = options && typeof options === "object" && "next" in options
  return delay(keyed ? options.next : options, {
    key: keyed ? options.key : undefined,
    ms,
  })
}

type Delay = Pick<TimerPlan, "key" | "debounce"> & { ms: number }
function bindTimer(this: TimerPlan & Delay): Runner {
  const { event, ms } = this
  return {
    ...this,
    onUnsubscribe: "cancel",
    run(_, { signal, parent, send }) {
      schedule(ms, { signal, clock: parent.clock, fire: () => send({ _tag: event }) })
    },
  }
}

export function delay(next: Outcome, spec: Delay) {
  const { ms } = spec
  if (!Number.isFinite(ms) || ms < 0) throw new RangeError(`Invalid delay: ${ms} ms`)
  return timer(next, { ...spec, bind: bindTimer })
}

export function timer(next: Outcome, spec: Pick<TimerPlan, "bind" | "key" | "debounce" | "ms">) {
  if (next === undefined) invalid("Deadline needs a delay and a destination")
  return {
    kind: "timer",
    next,
    [expand](context: Context) {
      const { name, timers } = context
      const event = name + ".after"
      reply(context, { event, choice: next, field: null })
      if (context.scope?.size) return
      timers.push(
        Object.freeze({
          ...owner(context),
          name,
          kind: "timer",
          manage,
          ...spec,
          event,
        }),
      )
    },
  }
}

export type Services = {
  readonly tasks?: object
  readonly onOutput?: unknown
  readonly children?: Record<string, Services>
}
export type Bindings = {
  parent: Launch["parent"]
  release?: (
    kind: "pause" | "stop" | "enter",
    stays: (keep: (tag: string) => boolean) => boolean,
  ) => void
  handles: Handles
  children: Map<string, Services> | undefined
  services: Map<string, unknown>
  control: Control | undefined
}

export function takeTask(services: Map<string, unknown>, name: string) {
  const service = services.get(name)
  if (typeof service !== "function") invalid(`Missing task for "${name}"`)
  services.delete(name)
  return service
}

export async function invoke(
  call: () => unknown,
  resolve: (value: unknown) => void,
  reject: (error: unknown) => void,
) {
  let value: unknown
  try {
    value = await call()
  } catch (error) {
    return reject(error)
  }
  resolve(value)
}

function bindTask(this: TaskPlan, { services, control }: Bindings): Runner {
  const { name, input, done, fail } = this
  const service = control ? undefined : takeTask(services, name)
  return {
    ...this,
    run(source, { signal, send, parent }) {
      const data = input === undefined ? source : select(source, input)
      const resolve = (value: unknown) => send({ _tag: done, ...(value !== undefined && { value }) })
      const reject = (error: unknown) => send({ _tag: fail, error } as Tagged)
      if (control) return control.task({ name, input: data, signal, resolve, reject })
      void invoke(() => (service as Task<unknown, unknown>)(data, { signal }), resolve, reject).catch(
        parent.report,
      )
    },
  }
}
