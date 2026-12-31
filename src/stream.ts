import {
  type Choice,
  type WatchPlan,
  select,
  type Outcome,
  type Context,
  reply,
  home,
} from "./activity.js"
import type { Key } from "./actor.js"
import type { Item, BatchFailure } from "./batch.js"
import { expand } from "./graph.js"
import { manage } from "./lifetime.js"
import { invalid, message, type bind, runtime } from "./model.js"
import { perKey } from "./schedule.js"
import { takeWatch } from "./service.js"
import { type Host, type Launch, schedule, type Launcher } from "./work.js"

export type KeyedWatchSpec<S, K extends Key, V> = {
  readonly when?: (data: S) => boolean
  readonly each?: Choice<S, Item<K, V>>
  readonly fail?: Choice<S, BatchFailure<K>>
}

export type KeyedWatchKeys = keyof KeyedWatchSpec<never, never, never>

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
  if (
    result &&
    typeof result === "object" &&
    "then" in result &&
    typeof result.then === "function"
  ) {
    void Promise.resolve(result)
      .then(settle, (cause: unknown) => {
        if (current()) onError(cause)
      })
      .catch(report)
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
  // A run that borrows outlasts its loans, and each of them has a signal of its own.
  const current = () => !run.over && !signal.aborted
  const channel: Record<string, unknown> = {
    ...(id !== undefined && { id }),
    signal,
    get: readVisit(signal, current, () => get().data),
  }
  if (push) {
    channel.push = push
    channel.after = (ms: number, value?: unknown) =>
      schedule(ms, { signal, clock: opts?.clock, fire: () => push(value) })
  }
  if (reject) channel.fail = reject
  const onError = reject ?? report
  try {
    attachCleanup(fn(input, channel), {
      signal,
      report,
      notify,
      current,
      onError,
    })
  } catch (cause) {
    if (current()) onError(cause)
  }
}

export const bindWatch = function (this: WatchPlan, host: Host): Launcher {
  const { control } = host
  const { name, input, keys, each, fail } = this
  const fn = control ? undefined : takeWatch(host, name)
  return (data, launch) => {
    const { signal, send, run } = launch
    // A keyed watch runs once per key, and tags its replies with it.
    const id = keys && (run.key as Key)
    const arg = keys ? id : input === undefined ? data : select(data, input)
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

export function stream(spec: unknown, binding: Pick<WatchPlan, "keys" | "needs" | typeof bind>) {
  const { keys } = binding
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
  if (keys && ("input" in job || "key" in job || "match" in job))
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
      const {
        input,
        when,
        key = input === undefined ? undefined : (data: unknown) => select(data, input),
      } = job
      jobs.push(
        Object.freeze({
          ...home(context),
          ...(keys && { items: perKey(keys) }),
          name,
          kind: "watch",
          [runtime]: manage,
          ...binding,
          input,
          key,
          when,
          each,
          fail,
        }),
      )
    },
  }
}
