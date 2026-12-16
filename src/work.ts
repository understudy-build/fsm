import type { Machine } from "./machine.js"
import type { Key } from "./actor.js"
import type { CellValues, Names, Source, Request, Provider, ProviderOf, Service } from "./activity.js"
import type { WatchRunner } from "./watch.js"
import type { Tagged, Variant, Edge, Transition } from "./model.js"

// Keep ownership and inherited services private to the session and its children.
export const host = Symbol("host")
export type Notify = <A>(listener: (value: A) => void, value: A) => void
export type TaskScope<P = never> = {
  readonly signal: AbortSignal
} & ([P] extends [never] ? {} : { readonly push: [P] extends [void] ? () => void : (value: P) => void })

export type Task<S, V, P = never> = (state: S, scope: TaskScope<P>) => PromiseLike<V>
type Value<E extends Tagged, K extends string> =
  Variant<E, `${K}.done`> extends { readonly value: infer V } ? V : void
type TaskFn<
  S extends Tagged,
  E extends Tagged,
  T,
  N extends string,
  F extends string = Source<T, N, "task">,
> = T[F & keyof T][N & keyof T[F & keyof T]] extends infer J
  ? ProviderOf<J> extends { item: infer K; result: infer R }
    ? (item: K, scope: { readonly id: K; readonly signal: AbortSignal }) => PromiseLike<R>
    : Task<
        J extends { spec: { input: infer Field extends keyof Variant<S, F> } }
          ? Variant<S, F>[Field]
          : Variant<S, F>,
        Value<E, N>,
        J extends Request<infer _S, infer _V, { each: unknown }, infer P> ? P : never
      >
  : never
type ReleaseNames<T, N extends string> = [
  Extract<CellValues<T>, { readonly spec: Provider<{ release: unknown }> }>,
] extends [never]
  ? never
  : {
      [K in N]: ProviderOf<Service<T, K, "task">> extends { release: unknown } ? K : never
    }[N]
type TasksFor<S extends Tagged, E extends Tagged, T, N extends string> = [N] extends [never]
  ? {}
  : { readonly [K in N]: TaskFn<S, E, T, K> } & ([ReleaseNames<T, N>] extends [never]
      ? {}
      : { readonly [K in ReleaseNames<T, N> as `${K}.release`]: Task<Value<E, K>, void> })
export type Tasks<S extends Tagged, E extends Tagged, T> = TasksFor<S, E, T, Names<T>>
export type TasksOf<M> =
  M extends Machine<infer S, infer E, infer _O, infer _R, infer T, infer _I, infer _P>
    ? Tasks<S, E, T>
    : never

type WatchFn<S extends Tagged, T, N extends string, F extends string = Source<T, N, "watch">> = T[F &
  keyof T][N & keyof T[F & keyof T]] extends infer J
  ? ProviderOf<J> extends {
      watch: true
      value: infer V
      each: infer HasEach extends boolean
      fail: infer HasFail extends boolean
      key: infer K
    }
    ? WatchRunner<
        Variant<S, F>,
        [K] extends [never]
          ? J extends { spec: { input: infer Field extends keyof Variant<S, F> } }
            ? Variant<S, F>[Field]
            : Variant<S, F>
          : K,
        V,
        HasEach,
        HasFail,
        K
      >
    : never
  : never
type WatchesFor<S extends Tagged, T, N extends string> = [N] extends [never]
  ? {}
  : { readonly [K in N]: WatchFn<S, T, K> }
export type Watches<S extends Tagged, T> = WatchesFor<S, T, Names<T, "watch">>
export type WatchesOf<M> =
  M extends Machine<infer S, infer _E, infer _O, infer _R, infer T, infer _I, infer _P>
    ? Watches<S, T>
    : never

// Reject misspelled keys across nested options while preserving contextual typing.
type KnownKeys<T, Shape> = [Exclude<keyof T, keyof Shape>] extends [never]
  ? unknown
  : Record<Exclude<keyof T, keyof Shape>, never>
type Callback = (...args: never[]) => unknown
type OutputKeys<C, Shape> = C extends Callback ? unknown : KnownKeys<C, Exclude<Shape, Callback>>
type ChildBindings<C, Settings> = KnownKeys<C, Settings> & {
  [N in keyof C & keyof Settings]: KnownKeys<C[N], NonNullable<Settings[N]>> & {
    [
      K in keyof C[N] & keyof NonNullable<Settings[N]> & ("tasks" | "watch" | "onOutput" | "children")
    ]: K extends "children"
      ? ChildBindings<C[N][K], NonNullable<NonNullable<Settings[N]>[K]>>
      : K extends "tasks" | "watch"
        ? KnownKeys<C[N][K], NonNullable<NonNullable<Settings[N]>[K]>>
        : OutputKeys<C[N][K], NonNullable<NonNullable<Settings[N]>[K]>>
  }
}
export type Installed<Settings, C> = [keyof C] extends [never]
  ? Settings
  : Settings &
      C &
      KnownKeys<C, Settings> & {
        [
          K in keyof C & keyof Settings & ("tasks" | "watch" | "children" | "onOutput")
        ]: K extends "children"
          ? NoInfer<ChildBindings<C[K], NonNullable<Settings[K]>>>
          : K extends "onOutput"
            ? NoInfer<OutputKeys<C[K], Settings[K]>>
            : KnownKeys<C[K], NonNullable<Settings[K]>>
      }

type WorkOptionsFor<S extends Tagged, E extends Tagged, T, TN extends string, WN extends string> = ([
  TN,
] extends [never]
  ? { readonly tasks?: never }
  : { readonly tasks: TasksFor<S, E, T, TN> }) &
  ([WN] extends [never] ? { readonly watch?: never } : { readonly watch: WatchesFor<S, T, WN> })
export type WorkOptions<S extends Tagged, E extends Tagged, T> = WorkOptionsFor<
  S,
  E,
  T,
  Names<T, "task">,
  Names<T, "watch">
>

export interface ParentHost {
  readonly get: () => Tagged
  readonly clock: Clock | undefined
  readonly report: (cause: unknown) => void
  readonly notify: Notify
}

export interface Launch {
  readonly key: unknown
  readonly signal: AbortSignal
  readonly send: (event: Tagged, options?: { stream?: true; guard?: () => boolean }) => void
  readonly current: () => boolean
  readonly ready: () => boolean
  readonly parent: ParentHost
}
export type Lifetime =
  | { readonly state: string; readonly keep?: never }
  | { readonly state?: never; readonly keep: (tag: string) => boolean }
export type Runner = Lifetime & {
  readonly when?: ((state: Tagged) => boolean) | undefined
  readonly same?: (before: unknown, after: unknown) => boolean
  readonly debounce?: true | undefined
  readonly reconcile?: ((nextKey: unknown) => (() => void) | undefined) | undefined
  readonly sync?: ((state: Tagged, key: unknown) => void) | undefined
  readonly detach?: (() => (() => void) | undefined) | undefined
  readonly run: (state: Tagged, launch: Launch) => void
  readonly key?: ((state: Tagged) => unknown) | undefined
  readonly onUnsubscribe?: "finish" | "cancel"
}

export interface Control {
  child(
    name: string,
    source: {
      edges: readonly Edge<Tagged, Tagged>[]
      read: () => { get: () => Tagged; attempt: (event: Tagged) => unknown } | undefined
    },
    item?: Key,
  ): Control
  onStep(step: Transition<Tagged, Tagged, Tagged, unknown>): void
  onOutput(output: Tagged): void
  task(operation: {
    name: string
    input: unknown
    item?: string | number
    detached?: true
    signal: AbortSignal
    push?: ((value: unknown) => void) | undefined
    resolve: (value: unknown) => void
    reject: (error: unknown) => void
  }): void
  watch(stream: {
    name: string
    input: unknown
    item?: Key
    signal: AbortSignal
    push?: ((value: unknown) => void) | undefined
    fail?: ((error: unknown) => void) | undefined
  }): void
}

const maxDelay = 2_147_483_647
export interface Clock {
  readonly now?: number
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
