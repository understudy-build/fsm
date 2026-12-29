import type { MachineView } from "./binding.js"
import type { ChildRef, Children, Checked, Omitted } from "./child.js"
import type { Deliver, Send, Ways } from "./direct.js"
import { deliver, type Batch, type Delivery } from "./edge.js"
import { bound, failed, follow, looped, placed, resumed, threw } from "./journal.js"
import type { Commit, Owner, Reply } from "./lifetime.js"
import type { Machine, RequiredEvents, Strict } from "./machine.js"
import {
  bind,
  cancelled,
  stopped,
  rawBrowser,
  invalid,
  runtime,
  startup,
  snapshot,
  type Entry,
  type Event,
  type Input,
  type IsNever,
  type Model,
  type Named,
  type Readable,
  type Receiver,
  type Snapshot,
  type Status,
  type Step,
  type VetoOf,
} from "./model.js"
import { expose, observers, receipt, sent } from "./ref.js"
import type { Cursor, Inbox, Moment, Sent, Turn, Waiter } from "./send.js"
import { tree } from "./tree.js"
import type { Handles, Position } from "./tree.js"
import { render } from "./view.js"
import type { Clock, ServiceOptions, Control } from "./work.js"

declare const process: { env: { NODE_ENV?: string } }

export type Key = string | number | bigint
interface Settings {
  readonly clock?: Clock | undefined
  /** Maximum synchronous steps in one send, including feedback from observers and work. */
  readonly maxSteps?: number | undefined
  readonly onError?: ((cause: unknown) => void) | undefined
}
interface Origin<S extends Snapshot, T> {
  readonly initial?: NoInfer<Input<S>> | undefined
  readonly restore?: NoInfer<Position<S, T>> | undefined
}
// Errors print the members in this order and cut off the rest, so what a machine needs comes first.
export type Options<S extends Snapshot, E extends Event, O, T> = NoInfer<ServiceOptions<S, E, T>> &
  (IsNever<T, O> extends true
    ? { readonly onOutput?: never }
    : NoInfer<{ readonly onOutput: Delivery<O> }>) &
  Settings &
  Origin<S, T>

export class FeedbackLoop extends Error {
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

export { observers }
const stale = Object.freeze({ status: "stale" } as const)
const queued = Object.freeze({ status: "queued" } as const)

// The event is the cheapest parameter to measure. The modifiers spare the compiler the rest.
export type Actions<
  out S extends Snapshot,
  E extends Event,
  in out K extends string,
  in out Row,
  in out T = {},
> = {
  readonly [J in RequiredEvents<Row> & E["type"]]: Send<
    T,
    Row[J],
    Named<E, J>,
    Sent<
      S,
      T,
      K,
      Row[J],
      Strict<S, K, Row[J], T> | VetoOf<Named<E, J>> | typeof queued | typeof stale
    >,
    K
  >
}

/** A borrowed actor can receive events but only its owner controls its lifetime. */
export interface ActorRef<out S extends Snapshot, E extends Event, in out T, out O, out R>
  extends Readable<S>, Receiver<E> {
  /** The current state with its sends. A send of an older state returns stale. */
  readonly view: MachineView<S, E, T>
  /** Deliver a message from outside, such as a socket or a queue. Use view.send for known events. */
  readonly attempt: Deliver<E, Ways<T>, Step<S, O, R> | typeof queued | typeof stale>
  readonly can: Deliver<E, Ways<T>, boolean>
}

export interface Observable<S> {
  readonly get: () => S
  readonly [observers]: Set<Waiter> | undefined
}

export interface Actor<
  out S extends Snapshot,
  E extends Event,
  in out T,
  out O,
  out R,
> extends ChildRef<S, E, T, O, R> {
  /** End the actor: cancel work, drop subscriptions and pending events. The last state survives. */
  readonly stop: () => void
}

export type ActorOf<M> =
  M extends Machine<infer S, infer E, infer O, infer R, infer T, infer _I, infer P>
    ? Actor<S, Exclude<E, { type: P }>, T, O, R>
    : never

interface Mail<E> extends Moment {
  readonly event: E
  readonly accept?: () => boolean
  readonly outcome?: Reply["outcome"]
  readonly actions?: object
  readonly commit?: Reply["commit"]
}

type Run = {
  /** Run work only while someone subscribes. By default work runs from creation until stop. */
  readonly run?: "observed" | undefined
}

/** An actor owns a live state and its work, which starts before this call returns. */
export function actor<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  I,
  P extends E["type"],
  const C extends object = never,
>(
  model: Machine<S, E, O, R, T, I, P>,
  options: Checked<C, S, T, O, Options<S, E, O, T> & Run, "run">,
): Actor<S, Exclude<E, { type: P }>, T, O, R>
export function actor<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  I,
  P extends E["type"],
  A extends readonly unknown[],
>(
  model: Machine<S, E, O, R, T, I, P>,
  ...options: Omitted<A, T, O, Options<S, E, O, T>>
): Actor<S, Exclude<E, { type: P }>, T, O, R>
export function actor<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  opts?: Options<S, E, O, T> & Run,
): Actor<S, Exclude<E, { type: P }>, T, O, R> {
  const app = session(model, { opts })
  if (opts?.run !== "observed") app.start()
  return Object.assign(expose(model, app), {
    stop() {
      app.close()?.()
    },
  })
}

/** Actors, component bindings and children all own one session. */
export function session<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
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
  type Public = Exclude<E, { type: P }>
  let entry: (Entry<S> & Batch<O>) | undefined = model[startup](opts?.restore ?? opts?.initial)
  let state: S = snapshot<S>(entry)
  const get = () => state
  const internal = new Set<string>(model.internal)
  const listeners = new Set<(state: S) => void>()
  // Every send wraps its event in a fresh envelope, including repeated events.
  const queue = new Set<Mail<E>>()
  const features = model[runtime]
  const maxSteps = opts?.maxSteps ?? 10_000
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw new RangeError("Invalid maxSteps")
  const [waiters, cursor, trace, place] = inbox()
  // Detaching renews the lifetime. Closing revokes it for good.
  let lifetime: object | undefined = {}
  let actions: object | undefined
  let view: (ReturnType<typeof render> & { children?: object }) | undefined
  // Zero marks an idle queue. Otherwise this is the number of the next delivery.
  let steps = 0
  const handles: Children<T> & Handles = Object.create(null)
  if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
    follow(handles, { model, get, waiters, owner, clock: opts?.clock, origin: !control && !owner })
  // A child declaration installs the tree manager, which delegates only
  // non-child plans to the flat scheduler.
  const manage = (features.mount ?? model.plans[0]?.[runtime]) as
    | typeof import("./mount.js").mount
    | undefined
  const work = manage?.(model.plans, {
    session,
    inbox,
    receipt,
    owner,
    entry,
    opts,
    handles,
    control,
    report,
    notify,
    get,
    internal,
    running,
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
  if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") placed(handles)

  // A child subscribes to itself at start, and pauses with its parent whoever else reads it.
  function running(): boolean {
    return listeners.size > 0 && (!owner || owner.running())
  }

  /** Actors and regions follow the same delivery order, including dropped messages. */
  function inbox(): Inbox {
    const waiters = new Set<Waiter>()
    let turn: Turn | undefined

    function cut() {
      turn!.deliveries.length = 0
      turn!.waiters = turn = undefined
    }

    function cursor(): Cursor {
      // A long synchronous producer can make many turns. Never split one send from its replies.
      if (!turn) queueMicrotask(cut)
      else if (!steps && turn.deliveries.length >= maxSteps) cut()
      return { turn: (turn ??= { waiters, deliveries: [] }) }
    }

    function place(step: NonNullable<Moment["step"]>, moment: Moment) {
      if (turn && !moment.step) {
        if (moment.cursor) moment.cursor.index = turn.deliveries.length
        turn.deliveries.push(moment)
      }
      moment.step = step
    }

    function trace<A extends NonNullable<Moment["step"]>>(step: A, moment: Moment = {}) {
      place(step, moment)
      if (!("state" in step)) moment.request?.end(step)
      for (const visit of waiters) visit(step, moment)
      return step
    }
    return [waiters, cursor, trace, place]
  }

  function visit() {
    const from = state.state
    const current: object = model[bind](state, {
      internal,
      send(event, routes) {
        const request = routes && features.open?.(routes, { from, receipt })
        const mail = { event: event as Public, actions: current, request, cursor: cursor() }
        return sent(current === actions ? drain(mail) : trace(stale, mail), mail)
      },
    })
    if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") bound(handles, current)
    return current
  }

  function report(cause: unknown, routed?: true) {
    // Simulation catches faults on the command that caused them.
    if (control && !routed) throw cause
    if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") {
      if (!routed) failed(handles, cause)
    }
    try {
      if (opts?.onError) return opts.onError(cause)
      if (owner || routed) return owner?.report(cause, routed)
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

  function output(delivery: Entry<S> & Batch<O>, batch: typeof lifetime) {
    delivery[deliver]?.({ output: opts?.onOutput, notify, current: () => batch === lifetime })
    // Terminal children close after their last output and before any new work starts.
    if (owner && batch === lifetime) notify(owner.commit, state)
  }

  function dispatch(mail: Mail<E>) {
    // A callback can stop and restart synchronously. An old batch must never resume.
    const batch = lifetime
    if (
      (mail.actions && mail.actions !== actions) ||
      mail.accept?.() === false ||
      batch !== lifetime
    )
      return trace(stale, mail)
    const prev = state
    const step = (model as Model<S, E, O, R>).attempt(prev, mail.event)
    const accepted = "state" in step
    // A guard or key can still throw here, or close the actor, before anything changes.
    const commit = accepted && batch === lifetime ? work?.prepare(step, mail) : undefined
    if (batch !== lifetime) return trace(stale, mail)
    mail.commit?.(step)
    place(step, mail)
    if (accepted) {
      if (step.kind === "enter") actions = undefined
      view = undefined
      state = snapshot<S>(step)
      flush(commit)()
    }
    trace(step, mail)
    control?.onStep({ prev, event: mail.event, step })
    if (accepted) {
      // New subscriptions start with the next commit.
      for (const listener of Array.from(listeners))
        if (listeners.has(listener)) notify(listener, state)
      output(step, batch)
    }
    return step
  }

  function discard(reason: Status = cancelled) {
    for (const mail of queue) {
      trace(reason, mail)
      mail.outcome?.complete(reason)
    }
    queue.clear()
  }

  function drain(message?: Mail<E> | Reply) {
    if (!lifetime) return trace(stale, message as Mail<E>)
    if (message) queue.add(message as Mail<E>)
    if (steps) return queued
    steps = 1
    let first: Step<S, O, R> | typeof stale = stale
    try {
      if (entry) {
        const initial = entry
        entry = undefined
        output(initial, lifetime)
      }
      do {
        for (const mail of queue) {
          if (steps++ > maxSteps) {
            // The queue was interrupted before the surviving visit could start work.
            work?.interrupt()
            trace(cancelled)
            const cause = new FeedbackLoop(maxSteps)
            if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
              looped(handles, cause)
            throw cause
          }
          queue.delete(mail)
          try {
            const step = dispatch(mail)
            if (mail === message) first = step
          } catch (cause) {
            trace(cancelled, mail)
            if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
              threw(handles, cause)
            // Only a direct caller can catch a reducer error. A nested sender already got "queued".
            if (mail === message && !mail.accept) throw cause
            report(cause)
          }
        }
        if (running()) work?.start(state)
      } while (queue.size)
      // The queue is empty now. A send without a step was dropped by a stop or by the end of its visit.
      return first
    } finally {
      if (queue.size) discard()
      steps = 0
    }
  }

  // Revoke access to the whole session now. Its owner runs cleanup after all
  // outgoing siblings have also detached.
  function release(next?: object) {
    if (!lifetime) return
    lifetime = next
    view = actions = undefined
    discard(stopped)
    listeners.clear()
    trace(stopped)
    return end("stop")
  }

  /** Revoke the work now, and return what aborts it. */
  function end(kind: "pause" | "stop") {
    return flush(work?.prepare({ kind, ...state }))
  }

  function flush(commit: Commit | undefined) {
    const after: (() => void)[] = []
    commit?.(after)
    return () => after.forEach((run) => run())
  }

  // The visit stays open, and with it every handle and each task that may finish.
  function pause() {
    trace(cancelled)
    return end("pause")
  }

  // The actor itself subscribes at start. Its subscription ends only on close.
  function subscribe(listener?: (state: S) => void) {
    if (!lifetime) return () => {}
    // Each subscription to the same callback has an independent lifetime.
    const entry = (state: S) => listener?.(state)
    listeners.add(entry)
    if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") resumed(handles)
    function remove() {
      if (listeners.delete(entry) && !listeners.size) pause()()
    }
    try {
      drain()
    } catch (error) {
      if (listener) remove()
      else release()?.()
      throw error
    }
    return remove
  }

  return {
    get [observers]() {
      return lifetime && waiters
    },
    children: Object.freeze<Children<T>>(handles),
    internal,
    enqueue: drain,
    start: subscribe,
    get,
    // Repeated reads of one commit return the same view.
    view() {
      const children = handles[tree]?.views.get()
      if (!view || view.children !== children)
        view = render(state, { send: (actions ??= visit()), children })
      return view
    },
    subscribe,
    pause,
    resume() {
      if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") resumed(handles)
      drain()
    },
    detach: () => release({}),
    close: release,
  }
}
