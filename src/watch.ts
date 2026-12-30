import {
  activation,
  home,
  keyOf,
  reply,
  takeWatch,
  type Choice,
  type Context,
  type Field,
  type Match,
  type Need,
  type Outcome,
  type Provider,
  type Spec,
  type WatchPlan,
  implementation,
} from "./activity.js"
import type { Key } from "./actor.js"
import type { BatchFailure, Item } from "./batch.js"
import { expand } from "./graph.js"
import { manage } from "./lifetime.js"
import { select, take } from "./loan.js"
import { bind, runtime, invalid, message, type IsVoid } from "./model.js"
import { perKey } from "./select.js"
import { schedule, type Host, type Launch, type Launcher } from "./work.js"

type KeyField<S> = {
  [K in Field<S>]: S[K] extends Iterable<Key> ? K : never
}[Field<S>]
type KeysArg<S> = KeyField<S> | ((data: S) => Iterable<Key>)
type KeyOf<S, I> = I extends (data: never) => Iterable<infer K extends Key>
  ? K
  : I extends keyof S
    ? S[I] extends Iterable<infer K extends Key>
      ? K
      : never
    : never

export type WatchSpec<S, V> = {
  readonly when?: (data: S) => boolean
  readonly key?: (data: S) => unknown
  readonly input?: keyof S & string
  readonly fail?: Choice<S, unknown>
} & (
  | { readonly each?: Choice<S, V>; readonly by?: never; readonly match?: never }
  | ({ readonly each?: never } & Match<S, V>)
)

export type KeyedWatchSpec<S, K extends Key, V> = {
  readonly when?: (data: S) => boolean
  readonly each?: Choice<S, Item<K, V>>
  readonly fail?: Choice<S, BatchFailure<K>>
}

export type KeyedWatchKeys = keyof KeyedWatchSpec<never, never, never>
type Exact<R> = Record<Exclude<keyof R, KeyedWatchKeys>, never>

export interface Stream<S, V, R = unknown> {
  readonly [expand]: (context: never) => void
  readonly kind: "watch"
  readonly spec: R
  readonly value?: (source: S) => V
}

type HasEachOf<R> = R extends { readonly each: unknown } | { readonly match: unknown }
  ? true
  : false
type HasFailOf<R> = R extends { readonly fail: unknown } ? true : false

type Declare<V> = {
  <S, const R>(
    spec: Spec<WatchSpec<S, V>, R>,
  ): Stream<
    S,
    V,
    R &
      Provider<{
        watch: true
        value: V
        each: HasEachOf<R>
        fail: HasFailOf<R>
        key: never
        failure: unknown
      }>
  >
  <S, const I extends KeysArg<S>, const R>(
    keys: I,
    spec: Spec<KeyedWatchSpec<S, KeyOf<S, I>, V>, R> & Exact<R>,
  ): Stream<
    S,
    Item<KeyOf<S, I>, V>,
    R &
      Provider<{
        watch: true
        value: V
        each: HasEachOf<R>
        fail: HasFailOf<R>
        key: KeyOf<S, I>
        failure: BatchFailure<KeyOf<S, I>>
      }>
  >
}

type WatchCleanup = void | (() => void)
export type WatchChannel<S, V, HasEach extends boolean, HasFail extends boolean, K = never> = {
  readonly signal: AbortSignal
  /** Read the latest data of the state, even after stay updates. */
  readonly get: () => S
} & ([K] extends [never] ? {} : { readonly id: K }) &
  (HasEach extends true
    ? {
        readonly push: IsVoid<HasEach, V> extends true ? () => void : (value: V) => void
        readonly after: IsVoid<HasEach, V> extends true
          ? (ms: number) => () => void
          : (ms: number, value: V) => () => void
      }
    : {}) &
  (HasFail extends true ? { readonly fail: (error: unknown) => void } : {})

export type WatchRunner<S, I, V, HasEach extends boolean, HasFail extends boolean, K = never> = (
  input: I,
  channel: WatchChannel<S, V, HasEach, HasFail, K>,
) => WatchCleanup | PromiseLike<WatchCleanup>

function attachCleanup(
  result: unknown,
  {
    signal,
    report,
    notify,
    fail,
  }: {
    signal: AbortSignal
    report: (cause: unknown) => void
    notify: <A>(handle: (value: A) => void, value: A) => void
    fail: (cause: unknown) => void
  },
) {
  function settle(value: unknown) {
    if (typeof value !== "function") return
    const run = () => notify(() => (value as () => void)(), undefined)
    if (signal.aborted) run()
    else signal.addEventListener("abort", run, { once: true })
  }
  if (
    result &&
    typeof result === "object" &&
    "then" in result &&
    typeof result.then === "function"
  ) {
    void Promise.resolve(result).then(settle, fail).catch(report)
  } else settle(result)
}

function readVisit(signal: AbortSignal, current: () => boolean, get: () => unknown) {
  return () => {
    signal.throwIfAborted()
    if (!current()) throw new DOMException("Scope ended", "AbortError")
    return get()
  }
}

function startWatch(
  fn: (input: unknown, channel: object) => unknown,
  input: unknown,
  options: {
    host: Host
    launch: Launch
    id?: Key | undefined
    push?: ((value?: unknown) => void) | undefined
    reject?: ((error: unknown) => void) | undefined
  },
) {
  const { host, launch, id, push, reject } = options
  const { signal, run } = launch
  const { opts, get, report, notify } = host
  const current = () => !run.over && !signal.aborted
  // Without a route for it, a failure goes to `onError`.
  const fail = (cause: unknown) => {
    if (current()) (reject ?? report)(cause)
  }
  const channel: Record<string, unknown> = {
    ...(id !== undefined && { id }),
    signal,
    fail,
    get: readVisit(signal, current, () => get().data),
  }
  if (push) {
    channel.push = push
    channel.after = (ms: number, value?: unknown) =>
      schedule(ms, { signal, clock: opts?.clock, fire: () => push(value) })
  }
  // Borrowed work finds what it holds here.
  Object.defineProperty(channel, activation, { value: run })
  try {
    attachCleanup(fn(input, channel), {
      signal,
      report,
      notify,
      fail,
    })
  } catch (cause) {
    fail(cause)
  }
}

function bindWatch(this: WatchPlan, host: Host): Launcher {
  const { control } = host
  const { name, keys, each, fail } = this
  const fn = control ? undefined : takeWatch(host, this)
  return (data, launch) => {
    const { signal, send, run } = launch
    // A keyed watch runs once per key, and tags its replies with it.
    const id = keys && (run.key as Key)
    const arg = keys ? id : take(this, data)
    const push = each
      ? (value?: unknown) => {
          if (!run.over) send(message(each, keys ? { id, value } : value), true)
        }
      : undefined
    const reject = fail
      ? (cause: unknown) => {
          if (!run.over) send(message(fail, keys ? { id, cause } : cause), true)
        }
      : undefined
    if (control)
      return control.watch({
        ...(id !== undefined && { item: id }),
        name,
        input: arg,
        signal,
        push,
        fail: reject,
      })
    startWatch(fn!, arg, { host, launch, id, push, reject })
  }
}

/** Declare a long-lived stream, subscription, or lifecycle effect in the machine table. */
export function watch<V = void>(): Declare<V>
export function watch<S, const R>(
  spec: Spec<WatchSpec<S, void>, R>,
): Stream<
  S,
  void,
  R &
    Provider<{
      watch: true
      value: void
      each: HasEachOf<R>
      fail: HasFailOf<R>
      key: never
      failure: unknown
    }>
>
export function watch<S, const I extends KeysArg<S>, const R>(
  keys: I,
  spec: Spec<KeyedWatchSpec<S, KeyOf<S, I>, void>, R> & Exact<R>,
): Stream<
  S,
  Item<KeyOf<S, I>, void>,
  R &
    Provider<{
      watch: true
      value: void
      each: HasEachOf<R>
      fail: HasFailOf<R>
      key: KeyOf<S, I>
      failure: BatchFailure<KeyOf<S, I>>
    }>
>
export function watch(first?: unknown, second?: unknown): unknown {
  if (first === undefined) return watch
  return stream(first, second)
}

/** A watch that brings its own runner takes what it borrows with it. */
export function stream(
  first: unknown,
  second?: unknown,
  own?: { readonly runner: unknown; readonly needs: Need },
) {
  const keyed = typeof first === "string" || typeof first === "function"
  const keys =
    typeof first === "string"
      ? (data: unknown) => select(data, first) as Iterable<Key>
      : typeof first === "function"
        ? (first as (data: unknown) => Iterable<Key>)
        : undefined
  const spec = keyed ? second : first
  const job = spec as {
    when?: (data: unknown) => boolean
    key?: (data: unknown) => unknown
    input?: string
    each?: Outcome
    by?: string
    match?: Record<string, Outcome>
    fail?: Outcome
  }
  if (!job || typeof job !== "object") invalid("Watch needs a configuration object")
  if (keyed && ("input" in job || "key" in job || "match" in job))
    invalid("Keyed watches accept only when, each and fail")
  if (job.each !== undefined && job.match !== undefined)
    invalid("Watch accepts either each or match, not both")
  return {
    kind: "watch",
    spec,
    [expand](context: Context) {
      const { name, jobs, scope } = context
      const each = job.each !== undefined || job.match !== undefined ? name + ".each" : undefined
      const fail = job.fail !== undefined ? name + ".fail" : undefined
      if (each) {
        reply(context, {
          event: each,
          carries: true,
          ...(job.match ? { by: job.by, match: job.match } : { choice: job.each! }),
        })
      }
      if (fail) reply(context, { event: fail, carries: false, choice: job.fail! })
      if (scope?.size) return
      const { input, when } = job
      jobs.push(
        Object.freeze({
          ...home(context),
          ...(keys && { items: perKey(keys) }),
          name,
          kind: "watch",
          [runtime]: manage,
          [bind]: bindWatch,
          ...(own && { needs: own.needs, [implementation]: own.runner }),
          input,
          key: keyOf(job, own?.needs.at),
          when,
          keys,
          each,
          fail,
        }),
      )
    },
  }
}
