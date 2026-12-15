import type { views } from "./view.js"
import type { manage } from "./lifetime.js"
import type { Node } from "./tree.js"
import type { Machine } from "./machine.js"
import type {
  CellValues,
  Plan,
  Names,
  Source,
  RowEventKeys,
  Provider,
  ProviderOf,
  Service,
} from "./activity.js"
import type { Input, Tagged, Variant, Edge, Transition } from "./model.js"

// Keep ownership and inherited services private to the session and its children.
export const host = Symbol("host")
export const configure = Symbol("configure")
export type Notify = <A>(listener: (value: A) => void, value: A) => void
export type Store = ReturnType<typeof views>
export type Publish = (
  owner: { name: string; notify: Notify | undefined },
  change: (previous: unknown) => unknown,
) => void
export interface Scope<S, E extends Tagged> {
  readonly [host]: {
    readonly get: () => Tagged
    readonly clock: Clock | undefined
    readonly report: (cause: unknown) => void
    readonly notify: Notify
    store: Store | undefined
    readonly plans: readonly Plan[]
    readonly restore: Node["children"] | undefined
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
  readonly onUnsubscribe?: never
  readonly key?: (state: S) => unknown
  readonly run: Work<S, E>
}
export type Task<S, V> = (state: S, scope: { readonly signal: AbortSignal }) => PromiseLike<V>
type Local<E extends Tagged, T, K> = K extends keyof T ? Variant<E, RowEventKeys<T[K]>> : never
type Job<S, E extends Tagged> = Work<S, E> | Activity<S, E>
type Value<E extends Tagged, K extends string> =
  Variant<E, `${K}.done`> extends { readonly value: infer V } ? V : void
type TaskFn<
  S extends Tagged,
  E extends Tagged,
  T,
  N extends string,
  F extends string = Source<T, N>,
> = T[F & keyof T][N & keyof T[F & keyof T]] extends infer J
  ? ProviderOf<J> extends { item: infer K; result: infer R }
    ? (item: K, scope: { readonly id: K; readonly signal: AbortSignal }) => PromiseLike<R>
    : Task<
        J extends { spec: { input: infer Field extends keyof Variant<S, F> } }
          ? Variant<S, F>[Field]
          : Variant<S, F>,
        Value<E, N>
      >
  : never
type ReleaseNames<T, N extends string> = [
  Extract<CellValues<T>, { readonly spec: Provider<{ release: unknown }> }>,
] extends [never]
  ? never
  : {
      [K in N]: ProviderOf<Service<T, K>> extends { release: unknown } ? K : never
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
// Infer the installed workers alongside their contextual types. An unconstrained
// intersection here would silently accept misspelled options.
type KnownKeys<T, Shape> = [Exclude<keyof T, keyof Shape>] extends [never]
  ? unknown
  : Record<Exclude<keyof T, keyof Shape>, never>
type Callback = (...args: never[]) => unknown
type OutputKeys<C, Shape> = C extends Callback ? unknown : KnownKeys<C, Exclude<Shape, Callback>>
type ChildBindings<C, Settings> = KnownKeys<C, Settings> & {
  [N in keyof C & keyof Settings]: KnownKeys<C[N], Settings[N]> & {
    [K in keyof C[N] & keyof Settings[N] & ("tasks" | "onOutput" | "children")]: K extends "children"
      ? ChildBindings<C[N][K], Settings[N][K]>
      : K extends "tasks"
        ? KnownKeys<C[N][K], Settings[N][K]>
        : OutputKeys<C[N][K], Settings[N][K]>
  }
}
export type Installed<Settings, C> = [keyof C] extends [never]
  ? Settings
  : Settings &
      C &
      KnownKeys<C, Settings> & {
        [
          K in keyof C & keyof Settings & ("work" | "tasks" | "children" | "onOutput")
        ]: K extends "children"
          ? NoInfer<ChildBindings<C[K], NonNullable<Settings[K]>>>
          : K extends "onOutput"
            ? NoInfer<OutputKeys<C[K], Settings[K]>>
            : C[K] extends Setup<infer W>
              ? NonNullable<Settings[K]> extends Setup<infer J>
                ? { spec: KnownKeys<W, J> }
                : never
              : KnownKeys<C[K], NonNullable<Settings[K]>>
      }

type WorkOptionsFor<S extends Tagged, E extends Tagged, T, N extends string> = {
  readonly work?: Setup<{ readonly [K in S["_tag"]]?: Job<Variant<S, K>, Local<E, T, K>> }>
} & ([N] extends [never] ? { readonly tasks?: never } : { readonly tasks: TasksFor<S, E, T, N> })
export type WorkOptions<S extends Tagged, E extends Tagged, T> = WorkOptionsFor<S, E, T, Names<T>>

export type Groups<S extends Tagged> = readonly (readonly [S["_tag"], ...S["_tag"][]])[]
export type Watches<S extends Tagged, E extends Tagged, G extends Groups<S>> = {
  readonly [I in keyof G]: { readonly from: G[I] } & NoInfer<Activity<Variant<S, G[I][number]>, E>>
}

export interface Launch {
  readonly key: unknown
  readonly signal: AbortSignal
  readonly send: (event: Tagged, commit?: () => void) => void
  readonly current: () => boolean
  readonly parent: Scope<Tagged, Tagged>[typeof host]
}
export type Lifetime =
  | { readonly state: string; readonly keep?: never }
  | {
      readonly state?: never
      readonly keep: (tag: string) => boolean
    }
export type Runner = Lifetime & {
  readonly same?: (before: unknown, after: unknown) => boolean
  readonly debounce?: true
  readonly run: (state: Tagged, launch: Launch) => void
  readonly key?: ((state: Tagged) => unknown) | undefined
  readonly onUnsubscribe?: "finish" | "cancel"
}
export type Setup<W, Kind extends "on" | "across" = "on"> = {
  readonly kind: Kind
  readonly spec: W
  readonly manage: typeof manage
  readonly views: typeof views | undefined
  readonly install: (model: { states: readonly string[] }) => Runner[]
}
// Capture the surrounding machine's unions for contextual inference through a setup call.
declare const context: unique symbol
export type Family<S, E extends Tagged, K> = {
  readonly [context]?: [S, E]
  readonly keys: (state: S) => Iterable<K>
  readonly run: (key: K, scope: Scope<S, E>) => NoInfer<Reply<E> | PromiseLike<Reply<E>>>
}
export type Watch<S extends Tagged, E extends Tagged, G extends Groups<S>, W = unknown> = Setup<
  Watches<S, E, G> & W,
  "across"
> & {
  readonly [context]?: [S, E, G]
}
export type Reconcile = (state: Tagged | undefined, leaving?: Runner[]) => Iterable<Runner>
export type Keyed<W> = {
  readonly manage: typeof manage
  readonly views: typeof views | undefined
  readonly spec: W
  readonly install: () => Reconcile
}

export interface Control {
  child(
    name: string,
    source: {
      edges: readonly Edge<Tagged, Tagged>[]
      read: () => { get: () => Tagged; send: (event: Tagged) => unknown } | undefined
    },
  ): Control
  onStep(step: Transition<Tagged, Tagged, Tagged, unknown>): void
  onOutput(output: Tagged): void
  task(operation: {
    name: string
    input: unknown
    item?: string | number
    detached?: true
    signal: AbortSignal
    resolve: (value: unknown) => void
    reject: (error: unknown) => void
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
