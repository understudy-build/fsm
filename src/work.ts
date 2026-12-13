import type { Machine } from "./machine.js"
import type { Plan, TaskStates, TaskInput } from "./activity.js"
import type { Input, Tagged, Variant } from "./model.js"

// Keep ownership and inherited services private to the session and its children.
export const host = Symbol("host")
export const configure = Symbol("configure")
export type Publish = (name: string, change: (previous: unknown) => unknown) => void
export interface Scope<S, E extends Tagged> {
  readonly [host]: {
    readonly get: () => Tagged
    readonly clock: Clock | undefined
    readonly report: (cause: unknown) => void
    readonly publish: Publish | undefined
  }
  readonly signal: AbortSignal
  /** Read the latest state of this visit, even after progress updates. */
  readonly get: () => S
  readonly send: (event: Input<E>) => void
  /** Schedules a cancellable event, automatically cleared on exit. */
  readonly after: (ms: number, event: Input<E>) => () => void
}

export type Reply<E extends Tagged> = void | Input<E> | (() => void)
export type Work<S, E extends Tagged> = (
  state: S,
  scope: Scope<S, E>,
) => Reply<E> | PromiseLike<Reply<E>>
export type Activity<S, E extends Tagged> = {
  readonly key?: (state: S) => unknown
  readonly run: Work<S, E>
}
export type Task<S, V> = (state: S, scope: { readonly signal: AbortSignal }) => PromiseLike<V>
type Local<E extends Tagged, T, K> = K extends keyof T ? Variant<E, keyof T[K] & string> : never
type Job<S, E extends Tagged> = Work<S, E> | Activity<S, E>
type Value<E extends Tagged, K extends string> =
  Variant<E, `${K}.done`> extends { readonly value: infer V } ? V : void
type Tasks<S extends Tagged, E extends Tagged, T> = {
  readonly [K in S["_tag"] & TaskStates<T>]: Task<TaskInput<Variant<S, K>, T[K & keyof T]>, Value<E, K>>
}
type Jobs<S extends Tagged, E extends Tagged, T> = {
  readonly [K in Exclude<S["_tag"], TaskStates<T>>]?: Job<Variant<S, K>, Local<E, T, K>>
} & Tasks<S, E, T>
/** Service implementations inferred from all task rows, including selected inputs. */
export type TasksOf<M> =
  M extends Machine<infer S, infer E, infer _O, infer _R, infer T, infer _I, infer _P>
    ? Tasks<S, E, T>
    : never
export type WorkOptions<S extends Tagged, E extends Tagged, T> = [TaskStates<T>] extends [never]
  ? { readonly work?: Jobs<S, E, T> }
  : { readonly work: Jobs<S, E, T> }

export type Groups<S extends Tagged> = readonly (readonly [S["_tag"], ...S["_tag"][]])[]
export type Watches<S extends Tagged, E extends Tagged, G extends Groups<S>> = {
  readonly [I in keyof G]: { readonly from: G[I] } & NoInfer<Activity<Variant<S, G[I][number]>, E>>
}

export type Runner<S, E extends Tagged> = {
  readonly run: Work<S, E>
  readonly key?: Activity<S, E>["key"]
  readonly from?: ReadonlySet<string>
  readonly onUnsubscribe?: "finish" | "cancel"
}

/** Install deadlines before starting requests. Both are revoked on exit, even on same-tag reentry. */
export function bindWork<S extends Tagged, E extends Tagged>(
  model: { readonly states: readonly string[]; readonly plans: readonly Plan[] },
  work: object | undefined,
) {
  const jobs = new Map<string, Runner<S, E>[]>()
  const owners = new Map<string, Runner<S, E>>()
  const provided = new Map<string, unknown>(Object.entries(work ?? {}))
  function add(tag: string, runner: Runner<S, E>) {
    const current = jobs.get(tag) ?? []
    current.push(runner)
    jobs.set(tag, current)
    return runner
  }
  // The compiler created each private event and paired its mapper with this exact state.
  for (const plan of model.plans) {
    const tag = plan.state
    if (plan.kind === "timer") {
      const timer = add(tag, {
        run: (_, scope) => scope.after(plan.ms, { _tag: plan.event } as E),
      })
      owners.set(plan.event, timer)
    } else {
      const run = provided.get(tag)
      if (typeof run !== "function") throw new TypeError(`Missing task for "${tag}"`)
      provided.delete(tag)
      const job = add(tag, {
        onUnsubscribe: plan.onUnsubscribe,
        async run(state, { signal }) {
          try {
            const input =
              plan.input === undefined
                ? state
                : Object.hasOwn(state, plan.input)
                  ? (state as Record<string, unknown>)[plan.input]
                  : undefined
            const value: unknown = await run(input, { signal })
            return { _tag: plan.done, ...(value === undefined ? {} : { value }) } as E
          } catch (error) {
            const failure = { _tag: plan.fail, error }
            return failure as unknown as E
          }
        },
      })
      owners.set(plan.done, job)
      owners.set(plan.fail, job)
    }
  }
  // The actor only starts these callbacks in their named state.
  for (const [tag, job] of provided as Map<string, Job<S, E>>) {
    if (!model.states.includes(tag)) throw new TypeError(`Unknown work state "${tag}"`)
    add(tag, typeof job === "function" ? { run: job } : { run: job.run, key: job.key })
  }
  return { jobs, owners }
}

const maxDelay = 2_147_483_647
export interface Clock {
  readonly schedule: (ms: number, fire: () => void) => () => void
}

const system: Clock = {
  schedule(ms, fire) {
    const timer = setTimeout(fire, ms)
    return () => clearTimeout(timer)
  },
}

export function schedule(
  ms: number,
  { signal, fire, clock = system }: { signal: AbortSignal; fire: () => void; clock: Clock | undefined },
) {
  if (Number.isNaN(ms) || ms < 0) throw new RangeError(`Invalid delay: ${ms} ms`)
  if (signal.aborted || ms === Infinity) return () => {}
  let clear: (() => void) | undefined
  function cancel() {
    clear?.()
    clear = undefined
    signal.removeEventListener("abort", cancel)
  }
  function arm(left: number) {
    clear = clock.schedule(Math.min(maxDelay, left), () => {
      if (left > maxDelay) arm(left - maxDelay)
      else {
        cancel()
        if (!signal.aborted) fire()
      }
    })
  }
  arm(ms)
  if (signal.aborted) cancel()
  else signal.addEventListener("abort", cancel, { once: true })
  return cancel
}
