import type { Call, Dispatch } from "./request.js"
import { expose, observers, stale } from "./ref.js"
import type { Owner, Reply } from "./lifetime.js"
import type { Handles, Position } from "./tree.js"
import {
  bind,
  cancelled,
  stopped,
  rawBrowser,
  invalid,
  runtime,
  startup,
  type Entry,
  type Args,
  type Input,
  type Readable,
  type Single,
  type Step,
  type Tagged,
  type Variant,
} from "./model.js"
import type { Children, RequiredBindings } from "./child.js"
import type { AutoTable, Machine, RequiredEvents, Strict } from "./machine.js"
import type { Clock, ServiceOptions, CheckOptions, Control } from "./work.js"
import { deliver, type Batch, type Delivery } from "./edge.js"

declare const process: { env: { NODE_ENV?: string } }

export type Key = string | number | bigint
interface BaseOptions<S extends Tagged, T> {
  readonly clock?: Clock | undefined
  /** Maximum synchronous steps in one send, including feedback from observers and work. */
  readonly maxSteps?: number | undefined
  readonly onError?: ((cause: unknown) => void) | undefined
  readonly initial?: NoInfer<S> | undefined
  readonly restore?: NoInfer<Position<S, T>> | undefined
}
export type Options<S extends Tagged, E extends Tagged, O extends Tagged, T> = BaseOptions<S, T> &
  NoInfer<ServiceOptions<S, E, T>> &
  ([O] extends [never] ? { readonly onOutput?: never } : NoInfer<{ readonly onOutput: Delivery<O> }>)

export class FeedbackLoop extends Error {
  readonly _tag = "FeedbackLoop"
  override readonly name = "FeedbackLoop"
  declare readonly limit: number
  constructor(limit: number) {
    super(
      (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
        ? "FeedbackLoop"
        : `Actor exceeded ${limit} synchronous steps`,
    )
    this.limit = limit
  }
}

export { observers, stale }
const queued = Object.freeze({ _tag: "queued" } as const)

// The event is the cheapest parameter to measure. The modifiers spare the compiler the rest.
export type Actions<
  out S extends Tagged,
  E extends Tagged,
  in out K extends string,
  in out Row,
  in out T = {},
> = {
  readonly [J in RequiredEvents<Row> & E["_tag"]]: (
    ...args: Args<Variant<E, J>>
  ) => Dispatch<S, T, Row[J], Strict<S, K, Row[J], AutoTable<T>> | typeof queued | typeof stale>
}

/** A borrowed actor can receive events but only its owner controls its lifetime. */
export interface ActorRef<
  out S extends Tagged,
  E extends Tagged,
  in out T,
  out O extends Tagged,
  out R,
> extends Readable<S> {
  /** Bind public event methods to the current visit. A late call cannot target another visit. */
  readonly at: <K extends S["_tag"]>(
    tag: K & Single<K>,
  ) => Actions<S, E, K, T[K & keyof T], T> | undefined
  /** Dynamic dispatch for untyped or wire events. Prefer state-scoped at(tag) or observe(actor). */
  readonly attempt: (event: Input<E>) => Step<S, O, R> | typeof queued | typeof stale
  readonly can: (event: Input<E>) => boolean
}

interface Waiters<S> {
  add: (visit: Waiter<S>) => void
  delete: (visit: Waiter<S>) => void
}
export interface Observable<S> {
  readonly get: () => S
  readonly [observers]: Waiters<S> | undefined
}

export interface Actor<
  out S extends Tagged,
  E extends Tagged,
  in out T,
  out O extends Tagged,
  out R,
> extends ActorRef<S, E, T, O, R> {
  /** Dynamic dispatch for untyped or wire events. Prefer state-scoped at(tag) or observe(actor). */
  readonly attempt: (event: Input<E>) => Step<S, O, R> | typeof queued
  readonly children: Children<T>
  /** Keep work alive independently of subscribers. Idempotent. */
  readonly start: () => Actor<S, E, T, O, R>
  /** Cancel work, drop subscriptions and pending events. The last state survives. */
  readonly stop: () => void
  readonly [observers]: Waiters<S>
}

export type ActorOf<M> =
  M extends Machine<infer S, infer E, infer O, infer R, infer T, infer _I, infer P>
    ? Actor<S, Exclude<E, { _tag: P }>, T, O, R>
    : never

type Mail<E> = {
  readonly event: E
  readonly accept?: () => boolean
  readonly request?: Call | undefined
  readonly outcome?: Reply["outcome"]
  readonly actions?: object
  readonly commit?: (accepted: boolean) => void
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
  const C extends object = {},
>(
  model: Machine<S, E, O, R, T, I, P>,
  options: Options<S, E, O, T> & C & NoInfer<CheckOptions<C, T>>,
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
>(
  model: Machine<S, E, O, R, T, I, P>,
  opts?: Options<S, E, O, T>,
): Actor<S, Exclude<E, { _tag: P }>, T, O, R> {
  return expose(model, session(model, { opts }))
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
>(
  model: Machine<S, E, O, R, T, I, P>,
  {
    opts,
    control,
    owner,
  }: {
    opts: Options<S, E, O, T> | undefined
    control?: Control | undefined
    owner?: Owner
  },
) {
  type Public = Exclude<E, { _tag: P }>
  let entry: (Entry<S> & Batch<O>) | undefined = model[startup](opts?.restore?.state ?? opts?.initial)
  let state = entry.state
  const get = () => state
  const internal = new Set<string>(model.internal)
  const waiters = new Set<Waiter<S>>()
  const listeners = new Set<(state: S) => void>()
  // Every send wraps its event in a fresh envelope, including repeated events.
  const queue = new Set<Mail<E>>()
  const maxSteps = opts?.maxSteps ?? 10_000
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw new RangeError("Invalid maxSteps")
  const features = model[runtime]
  const workflows = features.workflows?.()
  let lifetime = 0
  let actions: object | undefined
  // The pin keeps work active between subscriptions.
  const pin = () => {}
  // A defined counter means the queue is already draining.
  let steps: number | undefined
  const handles: Children<T> & Handles = Object.create(null)
  // A child declaration installs the tree manager, which delegates only
  // non-child plans to the flat scheduler.
  const manage = (features.mount ?? model.plans[0]?.[runtime]) as
    | typeof import("./mount.js").mount
    | undefined
  const work = manage?.(model.plans, {
    session,
    owner,
    entry,
    opts,
    handles,
    control,
    report,
    notify,
    get,
    internal,
    listeners,
    queue,
    send: drain,
  })
  if (
    (rawBrowser ? "production" : process.env.NODE_ENV) !== "production" &&
    !work &&
    opts &&
    Object.keys({ ...opts.children, ...opts.tasks, ...opts.watch }).length
  )
    invalid("Unknown binding")

  function report(cause: unknown) {
    // Simulation catches faults on the command that caused them.
    if (control) throw cause
    try {
      if (opts?.onError) return opts.onError(cause)
    } catch (error) {
      cause = error
    }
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

  function output(delivery: Entry<S> & Batch<O>, batch: number) {
    delivery[deliver]?.({ output: opts?.onOutput, notify, current: () => batch === lifetime })
    // Terminal children close after their last output and before any new work starts.
    if (owner && batch === lifetime) notify(owner.commit, state)
  }

  function dispatch(mail: Mail<E>) {
    if ((mail.actions && mail.actions !== actions) || mail.accept?.() === false) {
      mail.request?.end(stale)
      return
    }
    // A callback can stop and restart synchronously. An old batch must never resume.
    const batch = lifetime
    const prev = state
    const step = model.attempt(state, mail.event)
    const accepted = step._tag === "accepted"
    const commit = accepted ? workflows?.prepare(step, mail.request) : undefined
    const abort = accepted && work?.release(step, mail)
    if (!accepted || !listeners.size) mail.request?.end(accepted ? stopped : step)
    else commit?.()
    mail.commit?.(accepted)
    if (accepted) {
      if (step.kind === "enter") actions = undefined
      state = step.state
      if (abort) abort()
      for (const visit of waiters) visit(state)
    }
    control?.onStep({ prev, event: mail.event, step })
    if (accepted) {
      // New subscriptions start with the next commit.
      for (const listener of Array.from(listeners)) if (listeners.has(listener)) notify(listener, state)
      output(step, batch)
    }
    return step
  }

  function discard(reason: Tagged = cancelled) {
    for (const mail of queue) {
      mail.request?.end(reason)
      mail.outcome?.complete(reason)
    }
    queue.clear()
  }

  function drain(message?: Mail<E> | Reply) {
    if (message) queue.add(message as Mail<E>)
    if (steps !== undefined) return queued
    steps = 0
    let first: Step<S, O, R> | undefined
    try {
      if (entry) {
        const initial = entry
        entry = undefined
        output(initial, lifetime)
      }
      do {
        for (const mail of queue) {
          if (++steps > maxSteps) {
            // The queue was interrupted before the surviving visit could start work.
            work?.interrupt()
            workflows?.close()
            throw new FeedbackLoop(maxSteps)
          }
          queue.delete(mail)
          try {
            const step = dispatch(mail)
            if (steps === 1) first = step
          } catch (cause) {
            mail.request?.end()
            // Only a direct caller can catch a reducer error. A nested sender already got "queued".
            if (steps === 1 && !mail.accept) throw cause
            report(cause)
          }
        }
        if (listeners.size) work?.start(state)
      } while (queue.size)
      return first ?? queued
    } finally {
      if (queue.size) discard()
      steps = undefined
    }
  }

  // Revoke access to the whole session now. Its owner runs cleanup after all
  // outgoing siblings have also detached.
  function detach() {
    lifetime++
    discard(stopped)
    workflows?.close(stopped)
    listeners.clear()
    actions = undefined
    for (const visit of waiters) visit()
    return work?.release({ kind: "stop", state })
  }

  function attach(entry: (state: S) => void) {
    listeners.add(entry)
    function remove() {
      if (listeners.delete(entry) && !listeners.size) {
        if (entry === pin) detach()?.()
        else {
          workflows?.close()
          work?.release({ kind: "pause", state })()
        }
      }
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
    children: Object.freeze<Children<T>>(handles),
    internal,
    enqueue: drain,
    start() {
      if (!listeners.has(pin)) attach(pin)
    },
    get,
    at: ((tag: S["_tag"]) => {
      if (state._tag !== tag) return undefined
      if (!actions) {
        const visit: object = (actions = model[bind](state, {
          internal,
          send(event, route) {
            const request = route && features.open?.(route)
            const expired = visit !== actions || (owner && !listeners.size)
            if (expired) request?.end(stale)
            const step = expired ? stale : drain({ event: event as Public, actions: visit, request })
            return request?.promise ?? step
          },
        }))
      }
      return actions
    }) as ActorRef<S, Public, T, O, R>["at"],
    subscribe(listener: (state: S) => void) {
      // Each subscription to the same callback has an independent lifetime.
      return attach((state) => listener(state))
    },
    detach,
  }
}
