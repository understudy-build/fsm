import type { MachineView } from "./binding.js"
import type { Call, Moment, Sending, Sent, Waiter } from "./send.js"
import { expose, observers, Trail } from "./ref.js"
import { tree } from "./tree.js"
import { render } from "./view.js"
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
import type { ChildRef, Children, Checked, Omitted } from "./child.js"
import type { AutoTable, Machine, RequiredEvents, Strict } from "./machine.js"
import type { Clock, ServiceOptions, Control } from "./work.js"
import type { Deliver, Send, Ways } from "./direct.js"
import { deliver, type Batch, type Delivery } from "./edge.js"
import { bound, failed, follow, looped, placed, resumed, threw } from "./journal.js"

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
      Strict<S, K, Row[J], AutoTable<T>> | VetoOf<Named<E, J>> | typeof queued | typeof stale
    >
  >
}

/** A borrowed actor can receive events but only its owner controls its lifetime. */
export interface ActorRef<out S extends Snapshot, E extends Event, in out T, out O, out R>
  extends Readable<S>, Receiver<E> {
  /** The current state with its sends. A send belongs to its visit, so a late call returns stale. */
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
  readonly commit?: (accepted: boolean) => void
}

const idle = Object.freeze({})
// Tasks already run side by side and none of these promises reject, so waiting in turn is enough.
async function collect(tasks: Call["tasks"]) {
  const outcomes: [string, Status][] = []
  for (const name in tasks) outcomes.push([name, await tasks[name]!])
  // A task can be called __proto__, which an assignment would lose.
  return Object.fromEntries(outcomes)
}
// One getter serves every step: a getter per step would give each object a layout of its own.
const settled = {
  configurable: true,
  // Read once per step: React's use() needs a stable promise.
  get(this: { tasks: Call["tasks"] }) {
    const value = collect(this.tasks)
    Object.defineProperty(this, "settled", { value })
    return value
  },
}
// Pending outcomes stay out of enumeration, so a logged, stored or compared step is plain data.
export function sent(source: object, mail: Sending) {
  // Every send gets here, and one defineProperties call takes twice as long as these two.
  const define = Object.defineProperty
  const step = define({ ...source }, "tasks", { value: mail.request?.tasks ?? idle })
  return new Trail(define(step, "settled", settled), mail)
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
  const waiters = new Set<Waiter>()
  const listeners = new Set<(state: S) => void>()
  // Every send wraps its event in a fresh envelope, including repeated events.
  const queue = new Set<Mail<E>>()
  const maxSteps = opts?.maxSteps ?? 10_000
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw new RangeError("Invalid maxSteps")
  const features = model[runtime]
  // Kept only while the code that made a send still runs, so holding on to a step never holds on to
  // everything the actor did after it.
  let last: Moment | null = null
  let sends = 0
  let lifetime = 0
  let closed = false
  let actions: object | undefined
  let view: (ReturnType<typeof render> & { children?: object }) | undefined
  let seen: S | undefined
  // A defined counter means the queue is already draining.
  let steps: number | undefined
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
  if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") placed(handles)

  function visit() {
    const from = state.state
    const current: object = model[bind](state, {
      internal,
      send(event, routes) {
        const request = routes && features.open?.(routes, from)
        const mail = { event: event as Public, actions: current, request, waiters }
        // A loop that never yields would keep its whole past alive. Only a new send cuts the record,
        // so a wait right after a send always finds what that send led to.
        if (steps === undefined && sends++ > maxSteps) cut()
        if (!last) {
          last = {}
          queueMicrotask(cut)
        }
        return sent(current === actions ? drain(mail) : trace(stale, mail), mail)
      },
    })
    if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") bound(handles, current)
    return current
  }

  function cut() {
    if (last) last = last.next = null
    sends = 0
  }

  /** Tell everyone who waits what became of a message, or that none can arrive for now. */
  function trace<A extends NonNullable<Moment["step"]>>(step: A, moment: Moment = {}) {
    // A message that already ran can still fail, but it keeps its place.
    if (last && !moment.step) last = last.next = moment
    moment.step = step
    if (!("state" in step)) moment.request?.end(step)
    for (const visit of waiters) visit(step, moment)
    return step
  }

  function report(cause: unknown, routed?: true) {
    // Simulation catches faults on the command that caused them.
    if (control && !routed) throw cause
    if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") {
      if (!routed) failed(handles, cause)
    }
    try {
      if (opts?.onError) return opts.onError(cause)
      if (owner) return owner.report(cause, routed)
      if (routed) return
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
      trace(stale, mail)
      return
    }
    // A callback can stop and restart synchronously. An old batch must never resume.
    const batch = lifetime
    const prev = state
    const step = (model as Model<S, E, O, R>).attempt(state, mail.event)
    const accepted = step.status === "accepted"
    // A guard or key can still throw here, before anything changes.
    const abort = accepted && work?.release(step, mail)
    mail.commit?.(accepted)
    if (accepted) {
      if (step.kind === "enter") actions = undefined
      state = snapshot<S>(step)
      if (abort) abort()
    }
    trace(step, mail)
    control?.onStep({ prev, event: mail.event, step })
    if (accepted) {
      // New subscriptions start with the next commit.
      for (const listener of Array.from(listeners)) if (listeners.has(listener)) notify(listener, state)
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
    if (closed) return trace(stale, message as Mail<E>)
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
        if (listeners.size) work?.start(state)
      } while (queue.size)
      // The queue is empty now. A send without a step was dropped by a stop or by the end of its visit.
      return first ?? stale
    } finally {
      if (queue.size) discard()
      steps = undefined
    }
  }

  function close() {
    closed = true
    return detach()
  }

  // Revoke access to the whole session now. Its owner runs cleanup after all
  // outgoing siblings have also detached.
  function detach() {
    lifetime++
    discard(stopped)
    listeners.clear()
    actions = undefined
    trace(stopped)
    return work?.release({ kind: "stop", ...state })
  }

  function subscribe(listener: (state: S) => void) {
    if (closed) return () => {}
    // Each subscription to the same callback has an independent lifetime.
    const entry = (state: S) => listener(state)
    listeners.add(entry)
    if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") resumed(handles)
    function remove() {
      if (listeners.delete(entry) && !listeners.size) {
        trace(cancelled)
        work?.release({ kind: "pause", ...state })()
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
    get [observers]() {
      return closed ? undefined : waiters
    },
    children: Object.freeze<Children<T>>(handles),
    internal,
    enqueue: drain,
    // This listener keeps work active between subscriptions. A failed start leaves nothing behind.
    start() {
      listeners.add(() => {})
      if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") resumed(handles)
      try {
        drain()
      } catch (error) {
        close()?.()
        throw error
      }
    },
    get,
    // Repeated reads of one commit return the same view.
    view() {
      const send = (actions ??= visit())
      const children = handles[tree]?.views.get()
      if (!view || seen !== state || view.send !== send || view.children !== children)
        view = render((seen = state), { send, children })
      return view
    },
    subscribe,
    detach,
    close,
  }
}
