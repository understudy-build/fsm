import {
  bind,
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
import type { Manual, TaskStates } from "./activity.js"
import type { Machine, RequiredEvents, Strict } from "./machine.js"
import {
  host,
  schedule,
  type Clock,
  type Reply,
  type Groups,
  type Watches,
  type WorkOptions,
  bindWork,
  type Runner as WorkRunner,
  type Scope,
  type Publish,
} from "./work.js"

type Handler<O> = (output: O) => void
type Delivery<O extends Tagged> =
  | Handler<O>
  | (string extends O["_tag"] ? never : { readonly [K in O["_tag"]]: Handler<Variant<O, K>> })
export type Key = string | number | bigint
type Family<S, E extends Tagged, K extends Key> = {
  readonly keys: (state: S) => Iterable<K>
  readonly run: (key: K, scope: Scope<S, E>) => Reply<E> | PromiseLike<Reply<E>>
}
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
  readonly initial?: Initial
  readonly clock?: Clock
  /** Maximum synchronous steps in one send, including feedback from observers and work. */
  readonly maxSteps?: number
  readonly onStep?: (record: NoInfer<Transition<S, E, O, R>>) => void
  readonly onError?: (cause: unknown) => void
  readonly watch?: Watches<S, Manual<E, T>, G>
  /** One independent lifetime per distinct key. A removed key revokes its own replies immediately. */
  readonly each?: Family<S, Manual<E, T>, K>
} & NoInfer<WorkOptions<S, E, T>> &
  ([O] extends [never] ? { readonly onOutput?: never } : { readonly onOutput: NoInfer<Delivery<O>> })

export class FeedbackLoop extends Error {
  readonly _tag = "FeedbackLoop"
  override readonly name = "FeedbackLoop"
  readonly limit: number
  constructor(limit: number) {
    super(`Actor exceeded ${limit} synchronous steps. Check for an event feeding itself.`)
    this.limit = limit
  }
}

export class Stopped extends Error {
  readonly _tag = "Stopped"
  override readonly name = "Stopped"
  constructor() {
    super("Actor stopped before reaching the requested state")
  }
}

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
  /** Keep work alive independently of subscribers. Idempotent. */
  readonly start: () => Actor<S, E, T, O, R>
  /** Cancel work, drop subscriptions and pending events. The last state survives. */
  readonly stop: () => void
  readonly waitFor: <K extends S["_tag"]>(
    tag: K,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<Variant<S, K>>
}

export type ActorOf<M> =
  M extends Machine<infer S, infer E, infer O, infer R, infer T, infer _I, infer P>
    ? Actor<S, Exclude<E, { _tag: P }>, T, O, R>
    : never

type Mail<E> = { readonly event: E; readonly owner?: AbortSignal | number }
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
>(
  model: Machine<S, E, O, R, T, I, P>,
  options: Options<S, E, O, R, T, G, K>,
): Actor<S, Exclude<E, { _tag: P }>, T, O, R>
export function actor<S extends Tagged, E extends Tagged, R, T, I, P extends E["_tag"]>(
  model: Machine<S, E, never, R, T, I, P> &
    ([TaskStates<NoInfer<T>>] extends [never] ? unknown : never),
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
  type Public = Exclude<E, { _tag: P }>
  const waiters = new Set<Waiter<S>>()
  const { start, ...view } = open(model, { opts, waiters })
  const self: Actor<S, Public, T, O, R> = {
    ...view,
    start() {
      start()
      return self
    },
    waitFor<K extends S["_tag"]>(tag: K, { signal }: { signal?: AbortSignal } = {}) {
      return new Promise<Variant<S, K>>((resolve, reject) => {
        function clear() {
          waiters.delete(visit)
          signal?.removeEventListener("abort", abort)
        }
        function abort() {
          clear()
          reject(signal?.reason)
        }
        function visit(next?: S) {
          if (next && next._tag !== tag) return
          clear()
          if (next) resolve(next as Variant<S, K>)
          else reject(new Stopped())
        }
        if (signal?.aborted) return abort()
        signal?.addEventListener("abort", abort, { once: true })
        waiters.add(visit)
        visit(view.get())
      })
    },
  }
  return self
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
  const { internal, enqueue, ...view } = session(model, settings)
  return {
    ...view,
    can(input: Input<Public>) {
      const event = tagged<Public>(input)
      return !internal.has(event._tag) && model.can(view.get(), event)
    },
    send(input: Input<Public>) {
      const event = tagged<Public>(input)
      if (internal.has(event._tag))
        throw new TypeError(`Internal event "${event._tag}" requires a live scope`)
      return enqueue({ event })
    },
  }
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
    waiters = [],
    publish,
    child,
  }: {
    opts: Options<S, E, O, R, T, G, K> | undefined
    waiters?: Iterable<Waiter<S>>
    publish?: Publish
    child?: { current: () => boolean; complete: (state: S) => void }
  },
) {
  type Public = Exclude<E, { _tag: P }>
  type Runner = WorkRunner<S, E>
  type Job = Runner | K
  let state = opts?.initial ?? model.initial
  const get = () => state
  if (!model.states.includes(state._tag)) throw new TypeError(`Unknown source state "${state._tag}"`)
  const internal = new Set<string>(model.internal)
  const listeners = new Set<(state: S) => void>()
  const queue: Mail<E>[] = []
  const live = new Map<Job, { key: unknown; controller: AbortController }>()
  const maxSteps = opts?.maxSteps ?? 10_000
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1)
    throw new RangeError("maxSteps must be a positive safe integer")
  let head = 0
  let generation = 0
  let lifetime = 0
  let actions: object | undefined
  let pinned = false
  let draining = false
  const active = () => pinned || listeners.size > 0
  const { jobs, owners } = bindWork<S, E>(model, opts?.work)
  const watches = (opts?.watch ?? []).map(
    ({ from, run, key }) =>
      ({ run, key, from: new Set<string>(from) }) as unknown as Runner & { from: ReadonlySet<string> },
  )
  // Keyed workers share the same cancellation machinery as activities. Their keys
  // are primitives, so they cannot collide with the activity objects.
  const each = opts?.each as Family<S, E, K> | undefined
  const members = new Set<K>()
  let reconciled: S | undefined
  function reconcile(next: S | undefined, leaving?: Job[]) {
    if (!each || next === reconciled) return
    // Collect and check all keys before changing any live membership.
    const ids = new Set<K>()
    if (next)
      for (const key of each.keys(next)) {
        if (
          typeof key !== "string" &&
          typeof key !== "bigint" &&
          !(typeof key === "number" && Number.isFinite(key))
        )
          throw new TypeError("Work keys must be strings, finite numbers or bigints")
        ids.add(key)
      }
    reconciled = next
    for (const id of members)
      if (!ids.has(id)) {
        if (live.has(id)) leaving?.push(id)
        members.delete(id)
      }
    for (const id of ids) members.add(id)
  }

  // Detach every outgoing scope before firing any abort listener. A listener may resubscribe.
  function release(change: Accepted<S, O> | "pause" | "stop") {
    const leaving: Job[] = []
    for (const [job, visit] of live) {
      if (typeof job !== "object") continue
      if (change === "pause") {
        if (job.onUnsubscribe !== "finish") leaving.push(job)
      } else if (
        change === "stop" ||
        (job.from ? !job.from.has(change.state._tag) : change.kind === "enter") ||
        !Object.is(visit.key, job.key?.(change.state))
      ) {
        leaving.push(job)
      }
    }
    // Finish evaluating all other selectors before changing membership.
    reconcile(typeof change === "string" || !active() ? undefined : change.state, leaving)
    // Dropping the last subscription can pause work without ending the visit (React Strict Mode).
    if (change !== "pause" && (change === "stop" || change.kind === "enter")) {
      generation++
      actions = undefined
    }
    if (typeof change !== "string") state = change.state
    const controllers = leaving.map((job) => {
      const visit = live.get(job)!
      live.delete(job)
      return visit.controller
    })
    for (const controller of controllers) controller.abort()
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

  const parent = { get, clock: opts?.clock, report, publish }

  function begin(job: Job) {
    if (live.has(job) || !active() || queue.length) return
    const controller = new AbortController()
    const { signal } = controller
    const visit = { controller, key: typeof job === "object" ? job.key?.(state) : undefined }
    live.set(job, visit)
    const current = () => live.get(job) === visit
    const send = (input: Input<E>) => {
      if (!current()) return
      const event = tagged<E>(input)
      const owner = owners.get(event._tag)
      if (owner && owner !== job) throw new TypeError(`"${event._tag}" belongs to another activity`)
      enqueue({ event, owner: signal })
    }
    const fail = (cause: unknown) => {
      if (current()) report(cause)
    }
    function settle(reply: Reply<E>) {
      if (reply == null) return
      if (typeof reply === "function") {
        // Async setup can finish after cancellation. Release its resource immediately in that case.
        const cleanup = () => notify(reply, undefined)
        if (signal.aborted) cleanup()
        else signal.addEventListener("abort", cleanup, { once: true })
      } else if (typeof reply === "string" || typeof reply._tag === "string") send(reply)
    }
    try {
      const scope: Scope<S, E> = {
        [host]: parent,
        signal,
        send,
        get: () => {
          signal.throwIfAborted()
          // A sibling's cleanup can read this scope after detachment, before its abort fires.
          if (!current()) throw new DOMException("Scope ended", "AbortError")
          return state
        },
        after: (ms, input) => schedule(ms, { signal, clock: opts?.clock, fire: () => send(input) }),
      }
      const result = typeof job === "object" ? job.run(state, scope) : each!.run(job, scope)
      if (result !== null && typeof result === "object" && !("_tag" in result)) {
        if (typeof result.then === "function")
          void Promise.resolve(result).then(settle, fail).catch(report)
      } else settle(result)
    } catch (cause) {
      fail(cause)
    }
  }

  function deliver(outputs: readonly O[], batch: number) {
    const output = opts?.onOutput
    for (const item of outputs) {
      if (batch !== lifetime) break
      if (typeof output === "function") notify(output as Handler<O>, item)
      else if (output && Object.hasOwn(output, item._tag)) {
        // The output's tag selects exactly this variant.
        const handle = (output as unknown as Record<string, Handler<O>>)[item._tag]!
        notify(handle, item)
      } else throw new TypeError(`No output handler for "${item._tag}"`)
    }
  }

  function process({ event, owner }: Mail<E>) {
    if (typeof owner === "number" ? owner !== generation : owner?.aborted) return
    // A callback can stop and restart synchronously. An old batch must never resume.
    const batch = lifetime
    const prev = state
    const step = model.attempt(state, event)
    if (step._tag === "accepted") {
      release(step)
      for (const visit of waiters) visit(state)
    }
    if (opts?.onStep) notify(opts.onStep, { prev, event, step })
    if (step._tag === "accepted") {
      // New subscriptions start with the next commit.
      const current = [...listeners]
      for (const listener of current) if (listeners.has(listener)) notify(listener, state)
      if (batch === lifetime) deliver(step.outputs, batch)
      if (child && batch === lifetime) notify(child.complete, state)
    }
    return step
  }

  function drain() {
    if (draining) return
    draining = true
    let steps = 0
    let first: Step<S, O, R> | undefined
    try {
      do {
        while (head < queue.length) {
          if (++steps > maxSteps) throw new FeedbackLoop(maxSteps)
          const mail = queue[head++]!
          try {
            const step = process(mail)
            if (steps === 1) first = step
          } catch (cause) {
            // Only a direct caller can catch a reducer error. A nested sender already got "queued".
            if (steps === 1 && typeof mail.owner !== "object") throw cause
            report(cause)
          }
        }
        queue.length = head = 0
        if (active()) {
          reconcile(state)
          for (const job of watches) if (job.from.has(state._tag)) begin(job)
          for (const member of members) begin(member)
          for (const job of jobs.get(state._tag) ?? []) begin(job)
        }
      } while (queue.length)
      return first
    } finally {
      queue.length = head = 0
      draining = false
    }
  }
  function enqueue(mail: Mail<E>) {
    queue.push(mail)
    return drain() ?? queued
  }

  function bindVisit() {
    const owner = generation
    const events = new Set<string>()
    for (const edge of model.edges) {
      if (edge.from === state._tag && !internal.has(edge.event)) events.add(edge.event)
    }
    return bind(events, (event) => {
      // A view can still read a child's last snapshot after its owner has closed.
      if (owner !== generation || (child && !child.current())) return stale
      return enqueue({ event: event as Public, owner })
    })
  }

  return {
    internal,
    enqueue,
    start() {
      if (pinned) return
      pinned = true
      try {
        drain()
      } catch (error) {
        pinned = false
        if (!active()) release("stop")
        throw error
      }
    },
    get,
    at<K extends S["_tag"]>(tag: K) {
      if (state._tag !== tag) return undefined
      // The compiled row determines both the method keys and their event tags.
      actions ??= bindVisit()
      return actions as Actions<S, Public, K, T[K & keyof T]>
    },
    subscribe(listener: (state: S) => void) {
      const entry = (s: S) => listener(s)
      listeners.add(entry)
      const unsubscribe = () => {
        if (listeners.delete(entry) && !active()) release("pause")
      }
      try {
        drain()
      } catch (error) {
        unsubscribe()
        throw error
      }
      return unsubscribe
    },
    stop() {
      lifetime++
      pinned = false
      listeners.clear()
      queue.length = head = 0
      for (const visit of waiters) visit()
      release("stop")
    },
  }
}
