import type { Project } from "./author.js"
import { shape, skip, type Body, type Check, type ChoiceOf, type Route } from "./edge.js"
import type { Tagged, Variant } from "./model.js"

type Lifetime = "cancel" | "finish"
type Task<Done, Fail, Match, Key = string> = {
  readonly input?: Key
  readonly fail: Fail
  readonly onUnsubscribe?: Lifetime
} & ({ readonly done: Done; readonly match?: never } | { readonly match: Match; readonly done?: never })
type Timer<C> = readonly [ms: number, transition: C]

export type SimpleRow<K extends string> = Record<string, K> & {
  readonly [after]?: Timer<K>
  readonly [task]?: never
}

type Label<V> = V extends string ? V : V extends Tagged ? V["_tag"] : never
type Match<S extends Tagged, From, V, O, R> = [V] extends [string | Tagged]
  ? string extends Label<V>
    ? never
    : {
        readonly [K in Label<V>]: ChoiceOf<S, From, Extract<V, K | { _tag: K }>, O, R>
      }
  : never
type Operation<S extends Tagged, From, V, O, R> = Task<
  ChoiceOf<S, From, V, O, R>,
  ChoiceOf<S, From, unknown, O, R>,
  Match<S, From, V, O, R>,
  Exclude<keyof From & string, "_tag">
>

export type Table<S extends Tagged, E extends Tagged, O, R, A> = {
  readonly [F in S["_tag"]]: {
    readonly [T in E["_tag"]]?: ChoiceOf<S, Variant<S, F>, Variant<E, T>, O, R>
  } & { readonly [after]?: Timer<ChoiceOf<S, Variant<S, F>, void, O, R>> } & (F extends keyof A
      ? { readonly [task]: Operation<S, Variant<S, F>, A[F], O, R> }
      : { readonly [task]?: Operation<S, Variant<S, F>, void, O, R> })
}

type Success<T> = T extends { match: infer M } ? M[keyof M] : T extends { done: infer D } ? D : never
export type CheckActivity<S extends Tagged, F extends string, K, V, A> = K extends typeof task
  ? V extends { fail: infer X }
    ? Check<S, Success<V> | X, F> &
        Record<Exclude<keyof V, keyof Task<unknown, unknown, unknown>>, never> &
        (V extends { match: infer M }
          ? { match: Record<Exclude<keyof M, Label<A[F & keyof A]>>, never> }
          : unknown)
    : never
  : K extends typeof after
    ? V extends Timer<infer C>
      ? Check<S, C, F>
      : never
    : never

type Owners<T, K extends symbol> = {
  [F in keyof T & string]: T[F] extends Record<K, unknown> ? F : never
}[keyof T & string]
export type TaskInput<S, Row> = Row extends {
  readonly [task]: { readonly input: infer K extends keyof S }
}
  ? S[K]
  : S
export type TaskStates<T> = Owners<T, typeof task>
type Deadlines<T> = Owners<T, typeof after>
export type Manual<E, T> = Exclude<E, { readonly _tag: Replies<T, {}>["_tag"] }>

// A concrete recorded result identifies a single match arm, even if the task has several destinations.
export type Select<Row, F extends string, Event, Fallback> = Event extends {
  readonly _tag: `${F}.done`
  readonly value: infer V
}
  ? Row extends { readonly [task]: { readonly match: infer M } }
    ? M[Label<V> & keyof M]
    : Fallback
  : Fallback
type Result<A, F> = F extends keyof A ? A[F] : void
type Events<T, A> =
  | {
      [F in TaskStates<T>]:
        | ({ readonly _tag: `${F}.done` } & ([Result<A, F>] extends [void]
            ? unknown
            : { readonly value: Result<A, F> }))
        | { readonly _tag: `${F}.fail`; readonly error: unknown }
    }[TaskStates<T>]
  | { [F in Deadlines<T>]: { readonly _tag: `${F}.after` } }[Deadlines<T>]

// Expand the union so exported machines never reference a private module in their declarations.
export type Replies<T, A> = Events<T, A> extends infer E ? (E extends Tagged ? E : never) : never
export type Rows<T> = {
  [F in keyof T & string]: T[F] &
    (T[F] extends { readonly [task]: infer J extends { fail: unknown } }
      ? Record<`${F}.done`, Success<J>> & Record<`${F}.fail`, J["fail"]>
      : unknown) &
    (T[F] extends { readonly [after]: Timer<infer C> } ? Record<`${F}.after`, C> : unknown)
}

export type Plan =
  | {
      readonly state: string
      readonly kind: "task"
      readonly input: string | undefined
      readonly done: string
      readonly fail: string
      readonly onUnsubscribe: Lifetime
    }
  | { readonly state: string; readonly kind: "timer"; readonly ms: number; readonly event: string }

export type Branch<E = Tagged> = string | Route<Tagged, E, string | null, Body>
type Choice<E = Tagged> = Branch<E> | readonly Branch<E>[]
type Message = Tagged & { readonly value?: unknown; readonly error?: unknown }

export type Row = Record<string, Choice> & {
  readonly [shape]?: Project
  readonly [task]?: Task<Choice<unknown>, Choice<unknown>, Record<string, Choice<unknown>>>
  readonly [after]?: Timer<Choice<unknown>>
}

/** Project a recorded outcome back to the argument expected by its mapper. */
function project(
  choice: Choice<unknown>,
  {
    field,
    matches,
    states,
  }: {
    field?: "value" | "error"
    matches?: (arg: unknown) => boolean
    states: ReadonlyMap<string, Row>
  },
): Branch[] {
  const handlers: readonly Branch<unknown>[] = Array.isArray(choice) ? choice : [choice]
  if (!handlers.length) throw new TypeError("An activity needs a destination")
  return handlers.map((handler) => {
    const bare = typeof handler === "string"
    const carry = bare ? states.get(handler)?.[shape] : undefined
    if (bare && !matches && !carry) return handler
    const map = bare ? undefined : handler.map
    if (!bare && typeof map !== "function") throw new TypeError("Expected an activity mapper")
    return {
      to: bare ? handler : handler.to,
      map(state: Tagged, event: Message) {
        const arg = field ? event[field] : undefined
        if (matches && !matches(arg)) return skip
        return map ? map(state, arg) : (carry?.(state) ?? {})
      },
    }
  })
}

type Expansion = {
  state: string
  states: ReadonlyMap<string, Row>
  plans: Plan[]
  replies: [string, Choice][]
}
type Compiler = (input: Expansion) => void

// The only way to look up a compiler is to hold its fresh symbol. If that symbol is
// unused, dropping its creation and private entry together is unobservable.
const compilers: Record<symbol, Compiler> = Object.create(null)
function activity(name: string, compile: Compiler) {
  const key = Symbol(name)
  compilers[key] = compile
  return key
}

export function expand(
  state: string,
  {
    states,
    plans,
    entries,
    replies,
  }: {
    states: ReadonlyMap<string, Row>
    plans: Plan[]
    entries: [string, Choice][]
    replies: string[]
  },
) {
  const keys = Object.getOwnPropertySymbols(states.get(state)!)
  if (!keys.length) return
  const input: Expansion = { state, states, plans: [], replies: [] }
  for (const key of keys) compilers[key]?.(input)
  plans.push(...input.plans)
  for (const [name] of input.replies) replies.push(name)
  entries.push(...input.replies)
}

/** Run the state's task once per visit. */
export const task: unique symbol = /* @__PURE__ */ activity(
  "task",
  ({ state, states, plans, replies }) => {
    const job = states.get(state)![task]
    if (
      !job ||
      typeof job !== "object" ||
      !Object.hasOwn(job, "fail") ||
      Object.hasOwn(job, "done") === Object.hasOwn(job, "match")
    )
      throw new TypeError(`Task on "${state}" needs fail and exactly one of done or match`)
    const done = state + ".done"
    const fail = state + ".fail"
    const choices = job.match
      ? Object.entries(job.match).flatMap(([label, choice]) =>
          project(choice, {
            field: "value",
            states,
            matches: (value) =>
              (value && typeof value === "object" && "_tag" in value ? value._tag : value) === label,
          }),
        )
      : project(job.done, { field: "value", states })
    replies.unshift([done, choices], [fail, project(job.fail, { field: "error", states })])
    plans.push(
      Object.freeze({
        state,
        kind: "task",
        input: job.input,
        done,
        fail,
        onUnsubscribe: job.onUnsubscribe ?? "cancel",
      }),
    )
  },
) as typeof task

/** Start a deadline on entry. Leaving the state cancels it. */
export const after: unique symbol = /* @__PURE__ */ activity(
  "after",
  ({ state, states, plans, replies }) => {
    const timer = states.get(state)![after]
    if (!Array.isArray(timer) || timer.length !== 2)
      throw new TypeError(`Deadline on "${state}" needs a delay and a destination`)
    const [ms, next] = timer
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError(`Invalid delay: ${ms} ms`)
    const event = state + ".after"
    replies.push([event, project(next, { states })])
    plans.unshift(Object.freeze({ state, kind: "timer", ms, event }))
  },
) as typeof after
