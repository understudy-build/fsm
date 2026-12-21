import {
  lifetime,
  reply,
  select,
  takeWatch,
  selectKeys,
  type Bindings,
  type Choice,
  type Context,
  type Label,
  type Matched,
  type Outcome,
  type Provider,
  type WatchPlan,
} from "./activity.js"
import type { BatchFailure, Item } from "./batch.js"
import { keyedRunner } from "./family.js"
import { expand } from "./graph.js"
import { manage } from "./lifetime.js"
import { bind, runtime, invalid, type Tagged } from "./model.js"
import type { Key } from "./actor.js"
import { schedule, type Launch, type Runner } from "./work.js"

type KeyField<S> = {
  [K in keyof S]-?: S[K] extends Iterable<Key> ? K & string : never
}[keyof S]
type KeysArg<S> = KeyField<S> | ((state: S) => Iterable<Key>)
type KeyOf<S, I> = I extends (state: never) => Iterable<infer K extends Key>
  ? K
  : I extends keyof S
    ? S[I] extends Iterable<infer K extends Key>
      ? K
      : never
    : never

export type WatchSpec<S, V> = {
  readonly when?: (state: S) => boolean
  readonly key?: (state: S) => unknown
  readonly input?: Exclude<keyof S & string, "_tag">
  readonly fail?: Choice<S, unknown>
} & (
  | { readonly each?: Choice<S, V>; readonly match?: never }
  | ([V] extends [string | Tagged]
      ? string extends Label<V>
        ? never
        : {
            readonly each?: never
            readonly match: { [K in Label<V>]: Choice<S, Matched<V, K>> }
          }
      : never)
)

export type KeyedWatchSpec<S, K extends Key, V> = {
  readonly when?: (state: S) => boolean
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

type HasEachOf<R> = R extends { readonly each: unknown } | { readonly match: unknown } ? true : false
type HasFailOf<R> = R extends { readonly fail: unknown } ? true : false

type Declare<V> = {
  <S, const R extends WatchSpec<S, V>>(
    spec: R,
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
  <
    S,
    const I extends string | ((state: S) => Iterable<Key>),
    const R extends KeyedWatchSpec<S, KeyOf<S, I>, V> & Exact<R>,
  >(
    keys: I & KeysArg<S>,
    spec: R,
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
  /** Read the latest state of this visit, even after stay updates. */
  readonly get: () => S
} & ([K] extends [never] ? {} : { readonly id: K }) &
  (HasEach extends true
    ? {
        readonly push: [V] extends [void] ? () => void : (value: V) => void
        readonly after: [V] extends [void]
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
    current,
    onError,
  }: {
    signal: AbortSignal
    report: (cause: unknown) => void
    notify: <A>(handle: (value: A) => void, value: A) => void
    current: () => boolean
    onError: (cause: unknown) => void
  },
) {
  function settle(value: unknown) {
    if (typeof value !== "function") return
    const run = () => notify(() => (value as () => void)(), undefined)
    if (signal.aborted) run()
    else signal.addEventListener("abort", run, { once: true })
  }
  if (result && typeof result === "object" && "then" in result && typeof result.then === "function") {
    void Promise.resolve(result)
      .then(settle, (cause) => {
        if (current()) onError(cause)
      })
      .catch(report)
  } else settle(result)
}

function readVisit(signal: AbortSignal, current: () => boolean, get: () => Tagged) {
  return () => {
    signal.throwIfAborted()
    if (!current()) throw new DOMException("Scope ended", "AbortError")
    return get()
  }
}

function startWatch(
  fn: (input: unknown, channel: object) => unknown,
  input: unknown,
  launch: Pick<Launch, "signal" | "parent" | "current">,
  options: {
    id?: Key
    push?: ((value?: unknown) => void) | undefined
    reject?: ((error: unknown) => void) | undefined
  },
) {
  const { signal, parent, current } = launch
  const { id, push, reject } = options
  const channel: Record<string, unknown> = {
    ...(id !== undefined && { id }),
    signal,
    get: readVisit(signal, current, parent.get),
  }
  if (push) {
    channel.push = push
    channel.after = (ms: number, value?: unknown) =>
      schedule(ms, { signal, clock: parent.clock, fire: () => push(value) })
  }
  if (reject) channel.fail = reject
  const onError = reject ?? parent.report
  try {
    attachCleanup(fn(input, channel), {
      signal,
      report: parent.report,
      notify: parent.notify,
      current,
      onError,
    })
  } catch (cause) {
    if (current()) onError(cause)
  }
}

function bindSingle(this: WatchPlan, { watches, control }: Bindings): Runner {
  const { name, input, each, fail } = this
  const fn = control ? undefined : takeWatch(watches, name)
  return {
    ...lifetime(this),
    key: this.key,
    when: this.when,
    run(source, launch) {
      const { signal, send, current } = launch
      const data = input === undefined ? source : select(source, input)
      const push = each
        ? (value?: unknown) => {
            if (current()) send({ _tag: each, ...(value !== undefined && { value }) }, { stream: true })
          }
        : undefined
      const reject = fail
        ? (error: unknown) => {
            if (current()) send({ _tag: fail, error } as Tagged, { stream: true })
          }
        : undefined
      if (control) return control.watch({ name, input: data, signal, push, fail: reject })
      startWatch(fn!, data, launch, { push, reject })
    },
  }
}

function bindKeyed(this: WatchPlan, { watches, control }: Bindings): Runner {
  const { name, keys: readKeys, each, fail } = this
  const fn = control ? undefined : takeWatch(watches, name)
  return keyedRunner({
    ...lifetime(this),
    when: this.when,
    keys: (state) => selectKeys(readKeys!, state),
    start(id, _, launch) {
      const { signal, send, current } = launch
      const push = each
        ? (value?: unknown) => {
            if (current()) send({ _tag: each, value: { id, value } } as Tagged, { stream: true })
          }
        : undefined
      const reject = fail
        ? (cause: unknown) => {
            if (current()) send({ _tag: fail, error: { id, cause } } as Tagged, { stream: true })
          }
        : undefined
      if (control) return control.watch({ name, item: id, input: id, signal, push, fail: reject })
      startWatch(fn!, id, launch, { id, push, reject })
    },
  })
}

/** Declare a long-lived stream, subscription, or lifecycle effect in the machine table. */
export function watch<V = void>(): Declare<V>
export function watch<S, const R extends WatchSpec<S, void>>(
  spec: R,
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
export function watch<
  S,
  const I extends string | ((state: S) => Iterable<Key>),
  const R extends KeyedWatchSpec<S, KeyOf<S, I>, void> & Exact<R>,
>(
  keys: I & KeysArg<S>,
  spec: R,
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
  const keyed = typeof first === "string" || typeof first === "function"
  const keys =
    typeof first === "string"
      ? (state: Tagged) => select(state, first) as Iterable<Key>
      : typeof first === "function"
        ? (first as (state: Tagged) => Iterable<Key>)
        : undefined
  const spec = keyed ? second : first
  const job = spec as {
    when?: (state: Tagged) => boolean
    key?: (state: Tagged) => unknown
    input?: string
    each?: Outcome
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
      const { name, jobs, state, scope } = context
      const each = job.each !== undefined || job.match !== undefined ? name + ".each" : undefined
      const fail = job.fail !== undefined ? name + ".fail" : undefined
      if (each) {
        reply(context, {
          event: each,
          field: "value",
          ...(job.match ? { match: job.match } : { choice: job.each! }),
        })
      }
      if (fail) reply(context, { event: fail, choice: job.fail!, field: "error" })
      if (scope?.size) return
      const {
        input,
        when,
        key = input === undefined ? undefined : (source: Tagged) => select(source, input),
      } = job
      jobs.push(
        Object.freeze({
          ...(scope ? { keep: (tag: string) => scope.has(tag) } : { state }),
          name,
          kind: "watch",
          [runtime]: manage,
          [bind]: keys ? bindKeyed : bindSingle,
          input,
          key,
          when,
          keys,
          each,
          fail,
        }),
      )
    },
  }
}
