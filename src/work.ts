import type { Machine } from "./machine.js"
import type { Key } from "./actor.js"
import type {
  CellValues,
  Names,
  RawNames,
  Source,
  Request,
  Provider,
  ProviderOf,
  Service,
} from "./activity.js"
import type { Bindings, ChildNames, Member, RawChildNames } from "./child.js"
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
type UnknownKeys<C, Allowed extends PropertyKey> = [Exclude<keyof C, Allowed>] extends [never]
  ? unknown
  : Record<Exclude<keyof C, Allowed>, never>
type Callback = (...args: never[]) => unknown
type OptionKeys =
  | "clock"
  | "maxSteps"
  | "onStep"
  | "onError"
  | "initial"
  | "restore"
  | "tasks"
  | "watch"
  | "children"
  | "onOutput"
type ChildOptionKeys = "tasks" | "watch" | "onOutput" | "children" | "initial" | "onStep" | "onError"
type TaskKeyNames<T, N extends string = Names<T, "task">> = [N] extends [never]
  ? never
  : N | `${ReleaseNames<T, N>}.release`
type CheckKeyProp<C, K extends keyof C, Allowed extends PropertyKey> =
  Exclude<keyof NonNullable<C[K]>, Allowed> extends infer Bad extends PropertyKey
    ? [Bad] extends [never]
      ? unknown
      : { readonly [P in K]?: Record<Bad, never> }
    : unknown
type CheckOutputProp<C, O extends Tagged> = "onOutput" extends keyof C
  ? NonNullable<C["onOutput"]> extends Callback
    ? unknown
    : CheckKeyProp<C, "onOutput", O["_tag"]>
  : unknown
type CheckChildEntry<CC, M> =
  M extends Machine<infer _CS, infer _CE, infer CO, infer _CR, infer CT, infer _CI, infer _CP>
    ? CheckNested<CC, CT, CO, ChildOptionKeys>
    : unknown
type CheckChildrenProp<C, T> = "children" extends keyof C
  ? [C["children"]] extends [undefined]
    ? unknown
    : NonNullable<C["children"]> extends infer CC
      ? ChildNames<T> extends infer CN extends string
        ? UnknownKeys<CC, CN> & {
            readonly [N in keyof CC & CN]: CheckChildEntry<NonNullable<CC[N]>, Member<T, N>>
          } extends infer Checked
          ? { readonly children?: Checked }
          : unknown
        : unknown
      : unknown
  : unknown
type CheckNested<C, T, O extends Tagged, Allowed extends string> = [keyof C] extends [never]
  ? unknown
  : UnknownKeys<C, Allowed> &
      ("tasks" extends keyof C ? CheckKeyProp<C, "tasks", TaskKeyNames<T>> : unknown) &
      ("watch" extends keyof C ? CheckKeyProp<C, "watch", Names<T, "watch">> : unknown) &
      ("onOutput" extends keyof C ? CheckOutputProp<C, O> : unknown) &
      ("children" extends keyof C ? CheckChildrenProp<C, T> : unknown)
type MutualInit<C> = "initial" extends keyof C
  ? "restore" extends keyof C
    ? [Exclude<C["initial"], undefined>] extends [never]
      ? unknown
      : [Exclude<C["restore"], undefined>] extends [never]
        ? unknown
        : { readonly restore?: never }
    : unknown
  : unknown
export type CheckOptions<C, T, O extends Tagged, Extra extends string = never> = C extends unknown
  ? [keyof C] extends [never]
    ? unknown
    : MutualInit<C> & CheckNested<C, T, O, OptionKeys | Extra>
  : never

type ServiceKinds<T> = Extract<
  CellValues<T>,
  { readonly kind: "task" | "watch" | "child" | "join" }
>["kind"]
export type ServiceOptions<
  S extends Tagged,
  E extends Tagged,
  T,
  K extends string = ServiceKinds<T>,
> = [K] extends [never]
  ? { readonly tasks?: never; readonly watch?: never; readonly children?: never }
  : ("task" extends K
      ? { readonly tasks: TasksFor<S, E, T, RawNames<T, "task">> }
      : { readonly tasks?: never }) &
      ("watch" extends K
        ? { readonly watch: WatchesFor<S, T, RawNames<T, "watch">> }
        : { readonly watch?: never }) &
      ([Extract<K, "child" | "join">] extends [never]
        ? { readonly children?: never }
        : Bindings<T, S, RawChildNames<T>>)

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
