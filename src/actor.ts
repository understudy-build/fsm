import { tree, type Handles, type Position } from "./tree.js"
import {
  bind,
  invalid,
  names,
  tagged,
  type Accepted,
  type Args,
  type Input,
  type Readable,
  type Step,
  type Tagged,
  type Transition,
  type Variant,
} from "./model.js"
import type { Manual } from "./activity.js"
import type { Children, Bindings, RequiredBindings } from "./child.js"
import type { Machine, RequiredEvents, Strict } from "./machine.js"
import type {
  Clock,
  Groups,
  Watch,
  WorkOptions,
  Installed,
  Runner,
  Publish,
  Control,
  Family,
  Keyed,
} from "./work.js"
import { deliver, type Batch, type Delivery } from "./edge.js"

export type Key = string | number | bigint
export type Options<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  G extends Groups<S>,
  K extends Key,
  Initial = NoInfer<S>,
> = {
  readonly clock?: Clock
  /** Maximum synchronous steps in one send, including feedback from observers and work. */
  readonly maxSteps?: number
  readonly onStep?: (record: NoInfer<Transition<S, E, O, R>>) => void
  readonly onError?: (cause: unknown) => void
  readonly watch?: Watch<S, Manual<E, T>, G>
  /** One independent lifetime per distinct key. A removed key revokes its own replies immediately. */
  readonly each?: Keyed<Family<S, Manual<E, T>, K>>
} & (
  | { readonly initial?: Initial; readonly restore?: never }
  | { readonly restore: NoInfer<Position<S, T>>; readonly initial?: never }
) &
  NoInfer<WorkOptions<S, E, T> & Bindings<T>> &
  ([O] extends [never] ? { readonly onOutput?: never } : NoInfer<{ readonly onOutput: Delivery<O> }>)

export class FeedbackLoop extends Error {
  readonly _tag = "FeedbackLoop"
  override readonly name = "FeedbackLoop"
  readonly limit: number
  constructor(limit: number) {
    super(`Actor exceeded ${limit} synchronous steps`)
    this.limit = limit
  }
}

export const observers = Symbol("observers")

const queued = Object.freeze({ _tag: "queued" } as const)
export const stale = Object.freeze({ _tag: "stale" } as const)

export type Actions<S extends Tagged, E extends Tagged, K extends string, Row> = {
  readonly [J in RequiredEvents<Row> & E["_tag"]]: (
    ...args: Args<Variant<E, J>>
  ) => Strict<S, K, Row[J]> | typeof queued | typeof stale
}

/** A borrowed actor can receive events but only its owner controls its lifetime. */
export interface ActorRef<
  S extends Tagged,
  E extends Tagged,
  T,
  O extends Tagged,
  R,
> extends Readable<S> {
  /** Bind public event methods to the current visit. A late call cannot target another visit. */
  readonly at: <K extends S["_tag"]>(tag: K) => Actions<S, E, K, T[K & keyof T]> | undefined
  readonly send: (event: Input<E>) => Step<S, O, R> | typeof queued | typeof stale
  readonly can: (event: Input<E>) => boolean
}

export interface Actor<S extends Tagged, E extends Tagged, T, O extends Tagged, R> extends ActorRef<
  S,
  E,
  T,
  O,
  R
> {
  readonly send: (event: Input<E>) => Step<S, O, R> | typeof queued
  readonly children: Children<T>
  /** Keep work alive independently of subscribers. Idempotent. */
  readonly start: () => Actor<S, E, T, O, R>
  /** Cancel work, drop subscriptions and pending events. The last state survives. */
  readonly stop: () => void
  readonly [observers]: Set<Waiter<S>>
}

export type ActorOf<M> =
  M extends Machine<infer S, infer E, infer O, infer R, infer T, infer _I, infer P>
    ? Actor<S, Exclude<E, { _tag: P }>, T, O, R>
    : never

type Visit = {
  key: unknown
  controller: AbortController
  status: NonNullable<Runner["onUnsubscribe"]> | "spent" | "stream"
}
type Mail<E> = {
  readonly event: E
  readonly visit?: Visit
  readonly actions?: object
  readonly commit?: (() => void) | undefined
}
type Waiter<S> = (state?: S) => void

/** An actor owns a live state and its work. Pure sends need no start or subscription. */
export function actor<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
  const G extends Groups<S> = [],
  const K extends Key = Key,
  const C extends object = {},
>(
  model: Machine<S, E, O, R, T, I, P>,
  options: Installed<Options<S, E, O, R, T, G, K>, C>,
): Actor<S, Exclude<E, { _tag: P }>, T, O, R>
export function actor<S extends Tagged, E extends Tagged, R, T, I, P extends E["_tag"]>(
  model: Machine<S, E, never, R, T, I, P> &
    ([RequiredBindings<NoInfer<T>>] extends [never] ? unknown : never),
): Actor<S, Exclude<E, { _tag: P }>, T, never, R>
export function actor<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
  const G extends Groups<S> = [],
  const K extends Key = Key,
>(
  model: Machine<S, E, O, R, T, I, P>,
  opts?: Options<S, E, O, R, T, G, K>,
): Actor<S, Exclude<E, { _tag: P }>, T, O, R> {
  return open(model, { opts })
}

/** Component-owned sessions only need bound actions. Keep general dispatch optional. */
export function open<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
  const G extends Groups<S>,
  const K extends Key,
>(
  model: Machine<S, E, O, R, T, I, P>,
  settings: Parameters<typeof session<S, E, O, R, T, I, P, G, K>>[1],
) {
  type Public = Exclude<E, { _tag: P }>
  const { internal, enqueue, start, ...view } = session(model, settings)
  const self: Actor<S, Public, T, O, R> = {
    ...view,
    start() {
      start()
      return self
    },
    can(input: Input<Public>) {
      const event = tagged<Public>(input)
      return !internal.has(event._tag) && model.can(view.get(), event)
    },
    send(input: Input<Public>) {
      const event = tagged<Public>(input)
      if (internal.has(event._tag)) invalid(`Internal event "${event._tag}" requires a live scope`)
      return enqueue({ event })
    },
  }
  return self
}

/** Actors, component bindings and children all own one session. */
export function session<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
  const G extends Groups<S> = [],
  const K extends Key = Key,
>(
  model: Machine<S, E, O, R, T, I, P>,
  {
    opts,
    control,
    publish,
    child,
  }: {
    opts: Options<S, E, O, R, T, G, K> | undefined
    control?: Control | undefined
    publish?: Publish
    child?: { current: () => boolean; complete: (state: S) => void }
  },
) {
  type Public = Exclude<E, { _tag: P }>
  let state: S = opts?.restore?.state ?? opts?.initial ?? model.initial
  const get = () => state
  // Validate an initial override before installing any work.
  model[names](state)
  const internal = new Set<string>(model.internal)
  const waiters = new Set<Waiter<S>>()
  const listeners = new Set<(state: S) => void>()
  // Each send wraps the event once. Set iteration visits new sends in order, even after stop clears it.
  const queue = new Set<Mail<E>>()
  const live = new Map<Runner, Visit>()
  const maxSteps = opts?.maxSteps ?? 10_000
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1)
    throw new RangeError(`Invalid maxSteps: ${maxSteps}`)
  let lifetime = 0
  let actions: object | undefined
  // The pin keeps work active between subscriptions.
  const pin = () => {}
  let draining = false
  const watches = opts?.watch?.install(model) ?? []
  const reconcile = opts?.each?.install()
  const parent = {
    get,
    clock: opts?.clock,
    report,
    publish,
    plans: model.plans,
    restore: opts?.restore?.children,
  }
  const services = new Map<string, unknown>(Object.entries(opts?.tasks ?? {}))
  const handles: Children<T> & Handles = Object.create(null)
  const children = opts?.children && new Map(Object.entries<object>(opts.children))
  const jobs = model.plans.map((plan) => plan.bind({ parent, services, control, handles, children }))
  if (children?.size) invalid("Unknown child binding")
  if (services.size) invalid("Unknown task binding")
  jobs.push(...(opts?.work?.install(model) ?? []))
  // Detach every outgoing scope before firing any abort listener. A listener may resubscribe.
  function release(
    { kind, state: next }: { kind: Accepted<S, O>["kind"] | "pause" | "stop"; state: S },
    commit?: () => void,
  ) {
    const leaving: Runner[] = []
    for (const [job, visit] of live) {
      if (kind === "pause") {
        if (visit.status === "stream" || visit.status === "cancel") leaving.push(job)
      } else if (
        kind === "stop" ||
        (job.keep ? !job.keep(next._tag) : kind === "enter") ||
        !Object.is(visit.key, job.key?.(next))
      ) {
        leaving.push(job)
      }
    }
    // Finish evaluating all other selectors before changing membership.
    reconcile?.(listeners.size ? next : undefined, leaving)
    // Dropping the last subscription can pause work without ending the visit (React Strict Mode).
    if (kind === "stop" || kind === "enter") actions = undefined
    commit?.()
    if (kind !== "stay") handles[tree]?.release(kind, next._tag)
    state = next
    const controllers = leaving.map((job) => {
      const visit = live.get(job)
      live.delete(job)
      return visit?.controller
    })
    for (const controller of controllers) controller?.abort()
  }

  function report(cause: unknown) {
    if (opts?.onError) opts.onError(cause)
    else
      queueMicrotask(() => {
        throw cause
      })
  }

  // An observer defect cannot suppress another observer, an output or the next state's work.
  function notify<A>(handle: (value: A) => void, value: A) {
    try {
      const result: unknown = handle(value)
      if (result instanceof Promise) void result.catch(report)
    } catch (error) {
      report(error)
    }
  }

  function begin(job: Runner) {
    if (live.has(job) || !listeners.size || queue.size) return
    const controller = new AbortController()
    const visit: Visit = {
      controller,
      status: job.onUnsubscribe ?? "stream",
      key: job.key?.(state),
    }
    live.set(job, visit)
    const current = () => live.get(job) === visit
    try {
      job.run(state, {
        signal: controller.signal,
        parent,
        current,
        send(event, commit) {
          if (!current()) return
          drain({ event: event as E, visit, commit })
        },
      })
    } catch (cause) {
      if (current()) report(cause)
    }
  }

  function process({ event, visit, actions: owner, commit }: Mail<E>) {
    if (owner && owner !== actions) return
    if (visit) {
      if (visit.controller.signal.aborted || visit.status === "spent") return
      // Streams can send repeatedly. Only a task or timer consumes its activation.
      if (visit.status !== "stream") visit.status = "spent"
    }
    // A callback can stop and restart synchronously. An old batch must never resume.
    const batch = lifetime
    const prev = state
    const step = model.attempt(state, event)
    const accepted = step._tag === "accepted"
    if (accepted) {
      release(step, commit)
      for (const visit of waiters) visit(state)
    }
    if (opts?.onStep) notify(opts.onStep, { prev, event, step })
    if (accepted) {
      // New subscriptions start with the next commit.
      const current = [...listeners]
      for (const listener of current) if (listeners.has(listener)) notify(listener, state)
      const delivery: Accepted<S, O> & Batch<O> = step
      delivery[deliver]?.({ output: opts?.onOutput, notify, current: () => batch === lifetime })
      if (child && batch === lifetime) notify(child.complete, state)
    }
    return step
  }

  function drain(message?: Mail<E>) {
    if (message) queue.add(message)
    if (draining) return queued
    draining = true
    let steps = 0
    let first: Step<S, O, R> | undefined
    try {
      do {
        for (const mail of queue) {
          if (++steps > maxSteps) throw new FeedbackLoop(maxSteps)
          try {
            const step = process(mail)
            if (steps === 1) first = step
          } catch (cause) {
            // Only a direct caller can catch a reducer error. A nested sender already got "queued".
            if (steps === 1 && !mail.visit) throw cause
            report(cause)
          }
        }
        queue.clear()
        if (listeners.size) {
          const members = reconcile?.(state) ?? []
          for (const job of watches) if (job.keep!(state._tag)) begin(job)
          for (const job of members) begin(job)
          for (const job of jobs)
            if (job.keep ? job.keep(state._tag) : job.state === state._tag) begin(job)
        }
      } while (queue.size)
      return first ?? queued
    } finally {
      queue.clear()
      draining = false
    }
  }

  function bindVisit() {
    // The frozen action table identifies the visit, including when a click waits in the queue.
    const owner = bind(model[names](state), {
      internal,
      send(event) {
        // A view can still read a child's last snapshot after its owner has closed.
        if (owner !== actions || (child && !child.current())) return stale
        return drain({ event: event as Public, actions: owner })
      },
    })
    return owner
  }

  function attach(entry: (state: S) => void) {
    listeners.add(entry)
    function remove() {
      if (listeners.delete(entry) && !listeners.size)
        release({ kind: entry === pin ? "stop" : "pause", state })
    }
    try {
      drain()
    } catch (error) {
      remove()
      throw error
    }
    return remove
  }

  return {
    [observers]: waiters,
    children: Object.freeze(handles),
    internal,
    enqueue: drain,
    start() {
      if (!listeners.has(pin)) attach(pin)
    },
    get,
    at<K extends S["_tag"]>(tag: K) {
      if (state._tag !== tag) return undefined
      // The compiled row determines both the method keys and their event tags.
      actions ??= bindVisit()
      return actions as Actions<S, Public, K, T[K & keyof T]>
    },
    subscribe(listener: (state: S) => void) {
      // Each subscription to the same callback has an independent lifetime.
      return attach((state) => listener(state))
    },
    stop() {
      lifetime++
      listeners.clear()
      queue.clear()
      for (const visit of waiters) visit()
      release({ kind: "stop", state })
    },
  }
}
