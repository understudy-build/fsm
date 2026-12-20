import { expose, observers, stale } from "./ref.js"
import type { Owner, Reply } from "./lifetime.js"
import type { Handles, Position } from "./tree.js"
import {
  bind,
  invalid,
  startup,
  type Entry,
  type Args,
  type Input,
  type Readable,
  type Single,
  type Step,
  type Tagged,
  type Transition,
  type Variant,
} from "./model.js"
import type { Children, RequiredBindings } from "./child.js"
import type { AutoTable, Machine, RequiredEvents, Strict } from "./machine.js"
import type { Clock, ServiceOptions, CheckOptions, Control } from "./work.js"
import { deliver, type Batch, type Delivery } from "./edge.js"

export type Key = string | number | bigint
interface BaseOptions<S extends Tagged, E extends Tagged, O extends Tagged, R, T> {
  readonly clock?: Clock | undefined
  /** Maximum synchronous steps in one send, including feedback from observers and work. */
  readonly maxSteps?: number | undefined
  readonly onStep?: ((record: NoInfer<Transition<S, E, O, R>>) => void) | undefined
  readonly onError?: ((cause: unknown) => void) | undefined
  readonly initial?: NoInfer<S> | undefined
  readonly restore?: NoInfer<Position<S, T>> | undefined
}
export type Options<S extends Tagged, E extends Tagged, O extends Tagged, R, T> = BaseOptions<
  S,
  E,
  O,
  R,
  T
> &
  NoInfer<ServiceOptions<S, E, T>> &
  ([O] extends [never] ? { readonly onOutput?: never } : NoInfer<{ readonly onOutput: Delivery<O> }>)

export class FeedbackLoop extends Error {
  readonly _tag = "FeedbackLoop"
  override readonly name = "FeedbackLoop"
  declare readonly limit: number
  constructor(limit: number) {
    super(`Actor exceeded ${limit} synchronous steps`)
    this.limit = limit
  }
}

export { observers, stale }
const queued = Object.freeze({ _tag: "queued" } as const)

export type Actions<S extends Tagged, E extends Tagged, K extends string, Row, T = {}> = {
  readonly [J in RequiredEvents<Row> & E["_tag"]]: (
    ...args: Args<Variant<E, J>>
  ) => Strict<S, K, Row[J], T> | typeof queued | typeof stale
}

/** A borrowed actor can receive events but only its owner controls its lifetime. */
export interface ActorRef<
  S extends Tagged,
  E extends Tagged,
  T,
  out O extends Tagged,
  out R,
> extends Readable<S> {
  /** Bind public event methods to the current visit. A late call cannot target another visit. */
  readonly at: <K extends S["_tag"]>(
    tag: K & Single<K>,
  ) => Actions<S, E, K, T[K & keyof T], AutoTable<T>> | undefined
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
  S extends Tagged,
  E extends Tagged,
  T,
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
  options: Options<S, E, O, R, T> & C & NoInfer<CheckOptions<C, T, O>>,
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
  opts?: Options<S, E, O, R, T>,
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
    opts: Options<S, E, O, R, T> | undefined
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
  // Each send wraps the event once. Set iteration visits new sends in order, even after stop clears it.
  const queue = new Set<Mail<E>>()
  const maxSteps = opts?.maxSteps ?? 10_000
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw new RangeError("Invalid maxSteps")
  let lifetime = 0
  let actions: object | undefined
  // The pin keeps work active between subscriptions.
  const pin = () => {}
  // A defined counter means the queue is already draining.
  let steps: number | undefined
  const handles: Children<T> & Handles = Object.create(null)
  const work = model.plans[0]?.manage(model.plans, {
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
  if (!work && opts && Object.keys({ ...opts.children, ...opts.tasks, ...opts.watch }).length)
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

  function process(mail: Mail<E>) {
    if ((mail.actions && mail.actions !== actions) || mail.accept?.() === false) return
    // A callback can stop and restart synchronously. An old batch must never resume.
    const batch = lifetime
    const prev = state
    const step = model.attempt(state, mail.event)
    const accepted = step._tag === "accepted"
    const abort = accepted && work?.release(step, mail.event)
    mail.commit?.(accepted)
    if (accepted) {
      if (step.kind === "enter") actions = undefined
      state = step.state
      if (abort) abort()
      for (const visit of waiters) visit(state)
    }
    if (opts?.onStep) notify(opts.onStep, { prev, event: mail.event, step })
    if (accepted) {
      // New subscriptions start with the next commit.
      if (listeners.size > (listeners.has(pin) ? 1 : 0))
        for (const listener of Array.from(listeners))
          if (listeners.has(listener)) notify(listener, state)
      output(step, batch)
    }
    return step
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
          if (++steps > maxSteps) throw new FeedbackLoop(maxSteps)
          try {
            const step = process(mail)
            if (steps === 1) first = step
          } catch (cause) {
            // Only a direct caller can catch a reducer error. A nested sender already got "queued".
            if (steps === 1 && !mail.accept) throw cause
            report(cause)
          }
        }
        queue.clear()
        if (listeners.size) work?.start(state)
      } while (queue.size)
      return first ?? queued
    } finally {
      if (queue.size) queue.clear()
      steps = undefined
    }
  }

  // Revoke access to the whole session now. Its owner runs cleanup after all
  // outgoing siblings have also detached.
  function detach() {
    lifetime++
    listeners.clear()
    queue.clear()
    actions = undefined
    for (const visit of waiters) visit()
    return work?.release({ kind: "stop", state })
  }

  function attach(entry: (state: S) => void) {
    listeners.add(entry)
    function remove() {
      if (listeners.delete(entry) && !listeners.size) {
        if (entry === pin) detach()?.()
        else work?.release({ kind: "pause", state })()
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
          send: (event): Step<S, O, R> | typeof queued | typeof stale =>
            visit !== actions || (owner && !listeners.size)
              ? stale
              : drain({ event: event as Public, actions: visit }),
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
