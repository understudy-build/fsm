import type { MachineView } from "./binding.js"
import type { LoanOptions } from "./borrow.js"
import type { ChildRef, Children, Checked, Omitted } from "./child.js"
import type { Deliver, Send, Ways } from "./direct.js"
import { deliver, type Batch, type Delivery } from "./edge.js"
import { Inbox } from "./inbox.js"
import { bound, follow, placed } from "./journal.js"
import type { Commit, Owner, Reply } from "./lifetime.js"
import type { Machine, RequiredEvents, Strict } from "./machine.js"
import {
  bare,
  bind,
  internals,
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
  type Step,
  type VetoOf,
} from "./model.js"
import { expose, observers, receipt, sent } from "./ref.js"
import type { Cursor, Mail, Sent, Throw } from "./send.js"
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
  NoInfer<LoanOptions<T>> &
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

declare const measured: unique symbol
// Measuring any parameter but the output compares the whole view. The optional member is always empty.
// It only marks that measurement as unreliable, so that handles with different arguments are still
// compared member by member.
/** A borrowed actor can receive events but only its owner controls its lifetime. */
export interface ActorRef<out S extends Snapshot, in out E extends Event, in out T, O, out R>
  extends Readable<S>, Receiver<E> {
  readonly [measured]?: { readonly [K in keyof O & ""]?: unknown }
  /** The current state with its sends. A send of an older state returns stale. */
  readonly view: MachineView<S, E, T>
  /** Deliver a message from outside, such as a socket or a queue. Use view.send for known events. */
  readonly attempt: Deliver<E, Ways<T>, Step<S, O, R> | typeof queued | typeof stale>
  readonly can: Deliver<E, Ways<T>, boolean>
}

export interface Observable<S> {
  readonly get: () => S
  readonly [observers]: Inbox
}

export interface Actor<
  out S extends Snapshot,
  in out E extends Event,
  in out T,
  O,
  out R,
> extends ChildRef<S, E, T, O, R> {
  /** End the actor: cancel work, drop subscriptions and pending events. The last state survives. */
  readonly stop: () => void
}

export type ActorOf<M> =
  M extends Machine<infer S, infer E, infer O, infer R, infer T, infer _I, infer P>
    ? Actor<S, Exclude<E, { type: P }>, T, O, R>
    : never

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
  // The handle and this method outlive the session object, so they must not hold it.
  const { close } = app
  return Object.assign(expose(model, app), {
    stop() {
      close()?.()
    },
  })
}

/** Revoke or replace work now, and return what aborts it. */
function flush(commit: Commit | undefined) {
  const after: (() => void)[] = []
  commit?.(after)
  return () => after.forEach((run) => run())
}

/**
 * Actors, component bindings and children all own one session. Each function in it costs every actor
 * about 70 bytes, so what reads none of its variables lives outside.
 */
export function session<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  options: {
    opts: Options<S, E, O, T> | undefined
    control?: Control | undefined
    owner?: Owner
    /** Read at each call, since a component can replace its callbacks. By default the options hold them. */
    handlers?: (Pick<Settings, "onError"> & { readonly onOutput?: unknown }) | undefined
  },
) {
  const { opts, control, owner, handlers = opts } = options
  let entry: (Entry<S> & Batch<O>) | undefined = model[startup](opts?.restore ?? opts?.initial)
  let state: S = snapshot<S>(entry)
  const get = () => state
  const features = model[runtime]
  const internal = internals(model)
  let started = false
  // Each subscription to the same callback has an independent lifetime.
  let listeners: Set<{ readonly listener: ((state: S) => void) | undefined }> | undefined
  // Every send wraps its event in a fresh envelope, including repeated events. The first send makes the set.
  let queue: Set<Mail<E>> | undefined
  const maxSteps = opts?.maxSteps ?? 10_000
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw new RangeError("Invalid maxSteps")
  const inbox = new Inbox()
  inbox.running = running
  let actions: object | undefined
  let view: (ReturnType<typeof render> & { children?: object }) | undefined
  // Zero marks an idle queue. Otherwise this is the number of the next delivery.
  let steps = 0
  const handles: Children<T> & Handles = Object.create(bare)
  if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
    follow(handles, { model, get, inbox, owner, clock: opts?.clock, origin: !control && !owner })
  // A child declaration installs the tree manager, which delegates only
  // non-child plans to the flat scheduler.
  const manage = (features.mount ?? model.plans[0]?.[runtime]) as
    | typeof import("./mount.js").mount
    | undefined
  const work = manage?.(model.plans, {
    session,
    Inbox,
    cursor,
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
    waiting: () => queue?.size,
    send: drain,
  })
  if (
    (rawBrowser ? "production" : process.env.NODE_ENV) !== "production" &&
    !work &&
    opts &&
    Object.keys({ ...opts.children, ...opts.tasks, ...opts.watch, ...opts.resources }).length
  )
    invalid("Unknown binding")
  if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") placed(handles)

  // A child subscribes to itself at start, and pauses with its parent whoever else reads it.
  function running(): boolean {
    return (started || !!listeners?.size) && (!owner || owner.running())
  }

  function cursor(inbox: Inbox): Cursor {
    // A long synchronous producer can make many turns. Never split one send from its replies.
    if (!inbox.turn) queueMicrotask(() => inbox.cut())
    else if (!steps && inbox.turn.deliveries.length >= maxSteps) inbox.cut()
    return { turn: (inbox.turn ??= { inbox, deliveries: [] }) }
  }

  function report(cause: unknown, thrown: Throw = {}) {
    const { routed } = thrown
    if (control && !routed) return control.onError(cause)
    if (!routed) inbox.failed?.(cause, thrown)
    try {
      if (handlers?.onError) return handlers.onError(cause)
      if (owner || routed) return owner?.report(cause, thrown)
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

  function emit(delivery: Entry<S> & Batch<O>, batch: number) {
    delivery[deliver]?.({
      output: handlers?.onOutput as Delivery<O> | undefined,
      notify,
      current: () => batch === inbox.lifetime,
    })
    // Terminal children close after their last output and before any new work starts.
    if (owner && batch === inbox.lifetime) notify(owner.commit, state)
  }

  function dispatch(mail: Mail<E>) {
    // A callback can stop and restart synchronously. An old batch must never resume.
    const batch = inbox.lifetime
    if (
      (mail.actions && mail.actions !== actions) ||
      mail.accept?.() === false ||
      batch !== inbox.lifetime
    )
      return inbox.trace(stale, mail)
    const prev = state
    const step = (model as Model<S, E, O, R>).attempt(prev, mail.event)
    const accepted = "state" in step
    // A guard or key can still throw here, or close the actor, before anything changes.
    const commit = accepted && batch === inbox.lifetime ? work?.prepare(step, mail) : undefined
    if (batch !== inbox.lifetime) return inbox.trace(stale, mail)
    mail.commit?.(step)
    inbox.place(step, mail)
    if (accepted) {
      if (step.kind === "enter") inbox.begun = actions = undefined
      view = undefined
      state = snapshot<S>(step)
      flush(commit)()
    }
    inbox.trace(step, mail)
    control?.onStep({ prev, event: mail.event, step })
    if (accepted) {
      // New subscriptions start with the next commit.
      if (listeners)
        for (const entry of Array.from(listeners))
          if (listeners?.has(entry)) notify(entry.listener!, state)
      emit(step, batch)
    }
    return step
  }

  function drain(message?: Mail<E> | Reply) {
    if (!inbox.lifetime) return inbox.trace(stale, message as Mail<E>)
    queue ??= new Set()
    if (message) queue.add(message as Mail<E>)
    if (steps) return queued
    steps = 1
    let first: Step<S, O, R> | typeof stale = stale
    try {
      if (entry) {
        const initial = entry
        entry = undefined
        // Fresh automatic rules can ask for work. A restored snapshot holds no pending calls.
        if (initial.starts && !opts?.restore) flush(work?.prepare({ ...initial, kind: "stay" }))()
        emit(initial, inbox.lifetime)
      }
      do {
        for (const mail of queue) {
          if (steps++ > maxSteps) {
            // The queue was interrupted before the surviving visit could start work.
            work?.interrupt()
            inbox.trace(cancelled)
            const cause = new FeedbackLoop(maxSteps)
            inbox.failed?.(cause)
            throw cause
          }
          queue.delete(mail)
          try {
            const step = dispatch(mail)
            if (mail === message) first = step
          } catch (cause) {
            // Only a direct caller can catch a reducer error. A nested sender already got "queued".
            const escapes = mail === message && (!!mail.origin || !mail.accept)
            mail.thrown = { cause, escapes }
            inbox.trace(cancelled, mail)
            mail.commit?.(cancelled)
            if (control) {
              control.onError(cause, mail.event)
              if (escapes) return first
            } else if (escapes) throw cause
            else report(cause, mail.thrown)
          }
        }
        if (running()) {
          inbox.begun = true
          work?.start(state)
        }
      } while (queue.size)
      // The queue is empty now. A send without a step was dropped by a stop or by the end of its visit.
      return first
    } finally {
      if (queue.size) inbox.discard(queue, cancelled)
      // A start needs the set only while it runs. An actor that got a message will get more.
      queue = message && queue
      steps = 0
      work?.rest?.()
    }
  }

  // Revoke access to the whole session now. Its owner runs cleanup after all
  // outgoing siblings have also detached.
  function release(next = 0) {
    if (!inbox.lifetime) return
    inbox.lifetime = next
    started = false
    inbox.begun = view = actions = undefined
    if (queue) inbox.discard(queue, stopped)
    listeners = undefined
    inbox.trace(stopped)
    return flush(work?.prepare({ kind: "stop", ...state }))
  }

  // The visit stays open, and with it every handle and each task that may finish.
  function pause() {
    inbox.trace(cancelled)
    return flush(work?.prepare({ kind: "pause", ...state }))
  }

  function resume() {
    inbox.resumed?.()
    drain()
  }

  // Without a listener the actor keeps itself running, until it closes.
  function subscribe(listener?: (state: S) => void) {
    if (!inbox.lifetime) return () => {}
    const entry = { listener }
    if (listener) (listeners ??= new Set()).add(entry)
    else started = true
    function remove() {
      if (listeners?.delete(entry) && !listeners.size && !started) pause()()
    }
    try {
      resume()
    } catch (error) {
      if (listener) {
        inbox.failed?.(error)
        remove()
      } else release()?.()
      throw error
    }
    return remove
  }

  return {
    [observers]: inbox,
    children: Object.freeze<Children<T>>(handles),
    internal,
    enqueue: drain,
    start: subscribe,
    get,
    // Repeated reads of one commit return the same view.
    view() {
      const children = handles[tree]?.views.get()
      if (view && view.children === children) return view
      if (!actions) {
        const from = state.state
        const current: object = model[bind](state, {
          internal,
          send(event, routes) {
            const request = routes && features.open?.(routes, { from, receipt })
            const mail = { event: event as E, actions: current, request, cursor: cursor(inbox) }
            return sent(current === actions ? drain(mail) : inbox.trace(stale, mail), mail)
          },
        })
        if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
          bound(handles, current)
        actions = current
      }
      return (view = render(state, { send: actions, children }))
    },
    subscribe,
    pause,
    resume,
    detach: () => release(inbox.lifetime + 1),
    close: release,
  }
}
