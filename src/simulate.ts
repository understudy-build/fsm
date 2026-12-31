import type { Plan, Services } from "./activity.js"
import { observers, session as createSession, type Key, type Options } from "./actor.js"
import type { Loans } from "./borrow.js"
import type { Ask } from "./call.js"
import type { ChildKey, ChildKeyed, ChildNames, Member } from "./child.js"
import { virtualClock } from "./clock.js"
import type { Deliver, Ways } from "./direct.js"
import { alias, mute } from "./journal.js"
import { structuralKey } from "./key.js"
import type { Run } from "./lifetime.js"
import type { Machine } from "./machine.js"
import {
  rawBrowser,
  invalid,
  toEvent,
  type Event,
  type Input,
  type Snapshot,
  type Transition,
} from "./model.js"
import { expose } from "./ref.js"
import { capture, encodeKey, type Live, type Node } from "./tree.js"
import type { Control, Task, Tasks, Watches } from "./work.js"

declare const process: { env: { NODE_ENV?: string } }

type Jobs = Record<string, (...args: never[]) => PromiseLike<unknown>>
type Streams = Record<string, (...args: never[]) => unknown>
type Name<J> = keyof J & string
type Value<J extends Jobs, K extends Name<J>> = Awaited<ReturnType<J[K]>>
type PushArg<Fn extends (...args: never[]) => unknown> = Parameters<Fn>[1] extends {
  readonly push: (...args: infer A) => void
}
  ? A extends [infer V]
    ? V
    : void
  : never
type HasPush<Fn extends (...args: never[]) => unknown> = Parameters<Fn>[1] extends {
  readonly push: (...args: never[]) => void
}
  ? true
  : false
type HasFail<Fn extends (...args: never[]) => unknown> = Parameters<Fn>[1] extends {
  readonly fail: (error: unknown) => void
}
  ? true
  : false
type Answer<V> =
  | { readonly value: V; readonly error?: never }
  | { readonly error: unknown; readonly value?: never }
type StreamAnswer<Fn extends (...args: never[]) => unknown> =
  | (HasPush<Fn> extends true ? { readonly value: PushArg<Fn>; readonly error?: never } : never)
  | (HasFail<Fn> extends true ? { readonly error: unknown; readonly value?: never } : never)
type Settlement<J extends Jobs> = {
  [K in Name<J>]: { readonly kind: "settle"; readonly name: K; readonly id: number } & Answer<
    Value<J, K>
  >
}[Name<J>]
type Progress<J extends Jobs> = {
  [K in Name<J>]: HasPush<J[K]> extends true
    ? {
        readonly kind: "progress"
        readonly name: K
        readonly id: number
        readonly value: PushArg<J[K]>
      }
    : never
}[Name<J>]
type StreamCommand<W extends Streams> = {
  [K in Name<W>]: StreamAnswer<W[K]> extends never
    ? never
    : { readonly kind: "watch"; readonly name: K; readonly id: number } & StreamAnswer<W[K]>
}[Name<W>]
type LoanCommand<T, N extends string = Loans<T>> = [N] extends [never]
  ? never
  : { readonly kind: "lend" | "withdraw"; readonly name: N; readonly key?: unknown }
type Advance = { readonly kind: "advance"; readonly ms: number; readonly through?: number }
type Lifecycle = "pause" | "resume" | "stop"
type Local<E extends Event, J extends Jobs, W extends Streams, T> =
  | { readonly kind: "send"; readonly event: Input<E> }
  | Settlement<J>
  | Progress<J>
  | StreamCommand<W>
  | LoanCommand<T>
  | {
      [N in ChildNames<T>]: {
        readonly kind: "child"
        readonly name: N
        readonly id: number
        readonly command: ChildCommand<Member<T, N>>
      } & (ChildKeyed<T, N> extends true ? { readonly item: ChildKey<T, N> } : {})
    }[ChildNames<T>]
type ChildCommand<M> =
  M extends Machine<infer S, infer E, infer _O, infer _R, infer T, infer _I, infer P>
    ? Local<Exclude<E, { type: P }>, Tasks<S, E, T>, Watches<S, T>, T>
    : never
type Command<E extends Event, J extends Jobs, W extends Streams, T> =
  | Local<E, J, W, T>
  | Advance
  | { readonly kind: Lifecycle }

type Pending<J extends Jobs, K extends Name<J> = Name<J>> =
  K extends Name<J>
    ? {
        readonly name: K
        readonly id: number
        readonly item?: string | number
        readonly input: Parameters<J[K]>[0]
        readonly signal: AbortSignal
      }
    : never
type Operation<J extends Jobs> = {
  [K in Name<J>]: Pending<J, K> & {
    readonly resolve: (value: Value<J, K>) => boolean
    readonly reject: (error: unknown) => boolean
  } & (HasPush<J[K]> extends true
      ? {
          readonly push: [PushArg<J[K]>] extends [void]
            ? () => boolean
            : (value: PushArg<J[K]>) => boolean
        }
      : {})
}[Name<J>]

type PendingStream<W extends Streams, K extends Name<W> = Name<W>> =
  K extends Name<W>
    ? {
        readonly name: K
        readonly id: number
        readonly item?: Key
        readonly input: Parameters<W[K]>[0]
        readonly signal: AbortSignal
      }
    : never
type StreamHandle<W extends Streams> = {
  [K in Name<W>]: PendingStream<W, K> &
    (HasPush<W[K]> extends true
      ? {
          readonly push: [PushArg<W[K]>] extends [void]
            ? () => boolean
            : (value: PushArg<W[K]>) => boolean
        }
      : {}) &
    (HasFail<W[K]> extends true ? { readonly fail: (error: unknown) => boolean } : {})
}[Name<W>]

function settlement<J extends Jobs>(
  { name, id }: { name: string; id: number },
  answer: Answer<unknown>,
): Settlement<J> {
  // The pending task owns the command identity. A sample may have getters or unrelated fields.
  return (
    "error" in answer
      ? { kind: "settle", name, id, error: answer.error }
      : { kind: "settle", name, id, value: answer.value }
  ) as Settlement<J>
}

function streamStep(
  { name, id }: { name: string; id: number },
  answer: Answer<unknown>,
): { kind: "watch"; name: string; id: number; value?: unknown; error?: unknown } {
  return "error" in answer
    ? { kind: "watch", name, id, error: answer.error }
    : { kind: "watch", name, id, value: answer.value }
}

type ChildView<M, Inspect extends boolean> =
  M extends Machine<infer S, infer E, infer O, infer R, infer T, infer _I, infer P>
    ? Branch<S, E, O, R, P, Tasks<S, E, T>, Watches<S, T>, T, Inspect>
    : never

type Selection<Fn extends (...args: never[]) => unknown> = Parameters<Fn>[1] extends {
  readonly id: infer I
}
  ? [item: I]
  : []
type Branch<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  P extends string,
  J extends Jobs,
  W extends Streams,
  T,
  Inspect extends boolean,
> = {
  readonly get: () => S
  readonly outputs: readonly O[]
  readonly steps: readonly Transition<S, E, O, R>[]
  readonly children: {
    readonly [N in ChildNames<T>]?: ChildKeyed<T, N> extends true
      ? ReadonlyMap<ChildKey<T, N>, ChildView<Member<T, N>, Inspect>>
      : ChildView<Member<T, N>, Inspect>
  }
} & (Inspect extends true
  ? { readonly pending: readonly Pending<J>[]; readonly streams: readonly PendingStream<W>[] }
  : {
      readonly pending: readonly Operation<J>[]
      readonly streams: readonly StreamHandle<W>[]
      readonly job: <K extends Name<J>, const A extends Selection<J[K]>>(
        name: K,
        ...args: A
      ) => Extract<Operation<J>, { name: K }> &
        (A extends [infer I] ? { readonly input: I; readonly item: I } : {})
      readonly watch: <K extends Name<W>, const A extends Selection<W[K]>>(
        name: K,
        ...args: A
      ) => Extract<StreamHandle<W>, { name: K }> &
        (A extends [infer I] ? { readonly input: I; readonly item: I } : {})
      readonly send: Deliver<Exclude<E, { type: P }>, Ways<T>, void>
      /** Lend a resource again, as another thing. All of them are lent at first. */
      readonly lend: (name: Loans<T>, key?: unknown) => void
      /** Take a resource back, or one key of it. */
      readonly withdraw: (name: Loans<T>, key?: unknown) => void
    })

type Time = { readonly now: number; readonly next: number | undefined }
export type Simulation<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  P extends string,
  J extends Jobs,
  W extends Streams = {},
  T = {},
> = Branch<S, E, O, R, P, J, W, T, false> &
  Time & {
    readonly trace: readonly Command<Exclude<E, { type: P }>, J, W, T>[]
    readonly advance: (ms: number) => void
    readonly pause: () => void
    readonly resume: () => void
    readonly stop: () => void
  }

type Action =
  | { kind: "send"; event: Event | string }
  | Settlement<Jobs>
  | { kind: "progress"; name: string; id: number; value: unknown }
  | { kind: "watch"; name: string; id: number; value?: unknown; error?: unknown }
  | { kind: "child"; name: string; item?: Key; id: number; command: Action }
  | Loan
/** The owner lends a resource again, as another thing under the same name, or takes it back. */
type Loan = { readonly kind: "lend" | "withdraw"; readonly name: string; readonly key?: unknown }
type SamplesTree = {
  resources?: readonly string[]
  events: readonly (Event | string)[]
  tasks: Record<string, readonly Answer<unknown>[]>
  progress?: Record<string, readonly unknown[]>
  watch?: Record<string, readonly Answer<unknown>[]>
  children?: Record<string, SamplesTree>
}
type Source = Parameters<Control["child"]>[1]

type RuntimeOp = Operation<Record<string, Task<unknown, unknown>>> & {
  push?: (value?: unknown) => boolean
}
type RuntimeStream = {
  readonly name: string
  readonly id: number
  readonly item?: Key
  readonly input: unknown
  readonly signal: AbortSignal
  readonly push?: (value?: unknown) => boolean
  readonly fail?: (error: unknown) => boolean
}

/** Everything is lent at first. The machine only sees whether it is there, and when it is another. */
function standIn() {
  let lent = true
  // A command for one key counts until the next one for all of them.
  const things = new Map<unknown, object | undefined>()
  const listeners = new Set<{ notify: () => void }>()
  function change(key: unknown, there: boolean) {
    if (key === undefined) {
      lent = there
      things.clear()
    } else things.set(key, there ? {} : undefined)
    for (const entry of Array.from(listeners)) if (listeners.has(entry)) entry.notify()
  }
  return {
    supply: {
      get(key: unknown) {
        if (lent && !things.has(key)) things.set(key, {})
        return things.get(key)
      },
      subscribe(notify: () => void) {
        const entry = { notify }
        listeners.add(entry)
        return () => void listeners.delete(entry)
      },
    },
    /** What decides whether the next borrower finds something. */
    lent: () => ({
      all: lent,
      except: [...things].flatMap(([key, thing]) => (!thing === lent ? [key] : [])),
    }),
    lend: (key: unknown) => change(key, true),
    withdraw: (key: unknown) => change(key, false),
  }
}

// Let `explain` recognize the simulation of a child.
function named({ view, read }: ReturnType<typeof branch>): unknown {
  const live = read()
  if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production" && live)
    alias(view, live.children)
  return view
}

// Each child activation owns its pending jobs and streams. Wrap commands at every boundary
// so replay cannot deliver them to another sibling or a replacement visit.
function branch(
  source: Source,
  session: {
    record: (action: Action) => void
    serial: () => number
    step: (step: Transition<Snapshot, Event, unknown, unknown>, path?: Path) => void
    fail: (fault: Fault, path?: Path) => void
    /** Someone looks at how the simulation came here, not only at where it is. */
    recall: () => void
    birth: (path: Path) => void
    idle: (path?: Path) => boolean
  },
) {
  const pending = new Map<number, RuntimeOp>()
  const activeStreams = new Map<number, RuntimeStream>()
  // A child without a key sits alone in its family, under undefined.
  const families = new Map<
    string,
    Map<Key | undefined, { id: number; node: ReturnType<typeof branch> }>
  >()
  const outputs: unknown[] = []
  const steps: Transition<Snapshot, Event, unknown, unknown>[] = []
  let runs: Run[] = []
  const loans = new Map<string, ReturnType<typeof standIn>>()
  const answers: { name: string; item: unknown; value: unknown; signal: AbortSignal }[] = []
  const control: Control = {
    get idle() {
      return session.idle()
    },
    began(run) {
      runs = [...runs.filter(({ over }) => !over), run]
    },
    onStep(step) {
      session.step(step)
      steps.push(step)
    },
    onOutput(output) {
      outputs.push(output)
    },
    onError: (cause, event) => session.fail({ cause, event }),
    supply(name) {
      const loan = loans.get(name) ?? standIn()
      loans.set(name, loan)
      return loan.supply
    },
    child(name, child, item) {
      const id = session.serial()
      const below = (path: Path = []): Path => [
        item === undefined ? [name] : [name, encodeKey(item)],
        ...path,
      ]
      session.birth(below())
      const family = families.get(name) ?? new Map()
      families.set(name, family)
      const node = branch(
        { ...child, read: () => (family.get(item)?.id === id ? child.read() : undefined) },
        {
          ...session,
          record: (command) =>
            session.record({
              kind: "child",
              name,
              ...(item !== undefined && { item }),
              id,
              command,
            }),
          step: (step, path) => session.step(step, below(path)),
          fail: (fault, path) => session.fail(fault, below(path)),
          birth: (path) => session.birth(below(path)),
          idle: (path) => session.idle(below(path)),
        },
      )
      family.set(item, { id, node })
      return node.control
    },
    task({ name, input, signal, push, resolve, reject, item, detached }) {
      const id = session.serial()
      function settle(answer: Answer<unknown>) {
        if (!pending.delete(id)) return false
        session.record(settlement<Jobs>({ name, id }, answer))
        if ("error" in answer) reject(answer.error)
        else {
          answers.push({ name, item, value: answer.value, signal })
          resolve(answer.value)
        }
        return true
      }
      const op: RuntimeOp = {
        ...(item === undefined ? {} : { item }),
        name,
        get id() {
          session.recall()
          return id
        },
        signal,
        input,
        resolve: (value) => settle({ value }),
        reject: (error) => settle({ error }),
        ...(push
          ? {
              push(value?: unknown) {
                if (!pending.has(id)) return false
                session.record({ kind: "progress", name, id, value })
                push(value)
                return true
              },
            }
          : {}),
      }
      pending.set(id, op)
      if (!detached) signal.addEventListener("abort", () => pending.delete(id), { once: true })
    },
    watch({ name, input, item, signal, push, fail }) {
      const id = session.serial()
      const handle: RuntimeStream = {
        ...(item === undefined ? {} : { item }),
        name,
        get id() {
          session.recall()
          return id
        },
        signal,
        input,
        ...(push
          ? {
              push(value?: unknown) {
                if (!activeStreams.has(id)) return false
                session.record({ kind: "watch", name, id, value })
                push(value)
                return true
              },
            }
          : {}),
        ...(fail
          ? {
              fail(error: unknown) {
                if (!activeStreams.has(id)) return false
                session.record({ kind: "watch", name, id, error })
                fail(error)
                return true
              },
            }
          : {}),
      }
      activeStreams.set(id, handle)
      signal.addEventListener("abort", () => activeStreams.delete(id), { once: true })
    },
  }
  function active() {
    const app = source.read()
    if (!app) throw new RangeError("Inactive child")
    return app
  }
  /** The children that are open now. Those with a key follow, in the order the parent selects. */
  function* open() {
    for (const keyed of [false, true])
      for (const [name, family] of families) {
        if (family.has(undefined) === keyed) continue
        // A stay can reorder the live selection without starting any new child visits.
        const live = source.read()?.children[name]
        const items = keyed ? (live && "keys" in live ? live.keys() : []) : [undefined]
        for (const item of items) {
          const child = family.get(item)!
          if (child.node.read()) yield { name, item, ...child }
        }
      }
  }
  function run(action: Action): void {
    if (action.kind === "child") {
      const { name, item, id, command } = action
      const child = families.get(name)?.get(item)
      if (child?.id !== id || !child.node.read())
        throw new RangeError(
          `No active child ${name}${item === undefined ? "" : `[${String(item)}]`} #${id}`,
        )
      return child.node.run(command)
    }
    if (action.kind === "settle") {
      const job = pending.get(action.id)
      if (!job || job.name !== action.name)
        throw new RangeError(`No pending ${action.name} #${action.id}`)
      if ("error" in action) job.reject(action.error)
      else job.resolve(action.value)
      return
    }
    if (action.kind === "progress") {
      const job = pending.get(action.id)
      if (!job || job.name !== action.name || !job.push)
        throw new RangeError(`No pending ${action.name} #${action.id}`)
      job.push(action.value)
      return
    }
    if (action.kind === "watch") {
      const stream = activeStreams.get(action.id)
      if (!stream || stream.name !== action.name)
        throw new RangeError(`No active watch ${action.name} #${action.id}`)
      if ("error" in action) {
        if (!stream.fail) throw new RangeError(`Watch ${action.name} has no fail route`)
        stream.fail(action.error)
      } else {
        if (!stream.push) throw new RangeError(`Watch ${action.name} has no each route`)
        stream.push(action.value)
      }
      return
    }
    if (action.kind !== "send") {
      const loan = loans.get(action.name)
      if (!loan) throw new RangeError(`Nothing borrows "${action.name}"`)
      session.record(action)
      return loan[action.kind](action.key)
    }
    const event = toEvent(action.event)
    active().attempt(event)
    session.record({ kind: "send", event })
  }
  function choices(samples: SamplesTree, add: (action: Action) => void): void {
    const app = source.read()
    if (!app) return
    const current = app.get().state
    for (const event of samples.events) {
      const { type } = toEvent(event)
      if (source.edges.some((edge) => edge.from === current && edge.event === type))
        add({ kind: "send", event })
    }
    for (const name of samples.resources ?? []) {
      const loan = loans.get(name)
      if (loan) add({ kind: loan.lent().all ? "withdraw" : "lend", name })
    }
    for (const job of pending.values()) {
      for (const answer of samples.tasks[job.name]!) add(settlement<Jobs>(job, answer))
      const ticks = samples.progress?.[job.name]
      if (ticks && job.push)
        for (const value of ticks) add({ kind: "progress", name: job.name, id: job.id, value })
    }
    for (const stream of activeStreams.values()) {
      if (!stream.push && !stream.fail) continue
      if (!samples.watch || !Object.hasOwn(samples.watch, stream.name))
        invalid("Missing samples for watch " + stream.name)
      for (const answer of samples.watch[stream.name]!) add(streamStep(stream, answer))
    }
    for (const { name, item, id, node } of open()) {
      const child = samples.children?.[name]
      if (!child) invalid("Missing samples for child " + name)
      node.choices(child, (command) =>
        add({ kind: "child", name, ...(item !== undefined && { item }), id, command }),
      )
    }
  }
  const view = {
    get: () => active().get(),
    get steps() {
      session.recall()
      return steps
    },
    get outputs() {
      session.recall()
      return outputs
    },
    get children(): Record<string, unknown> {
      const active: Record<string, unknown> = Object.create(null)
      for (const { name, item, node } of open()) {
        if (item === undefined) active[name] = named(node)
        else ((active[name] ??= new Map()) as Map<Key, unknown>).set(item, named(node))
      }
      return active
    },
    get pending() {
      return [...pending.values()]
    },
    get streams() {
      return [...activeStreams.values()]
    },
    job(name: string, item?: string | number) {
      let found: RuntimeOp | undefined
      for (const job of pending.values()) if (job.name === name && job.item === item) found = job
      if (!found) throw new RangeError(`No pending task "${name}"`)
      return found
    },
    watch(name: string, item?: Key) {
      let found: RuntimeStream | undefined
      for (const stream of activeStreams.values())
        if (stream.name === name && stream.item === item) found = stream
      if (!found) throw new RangeError(`No active watch "${name}"`)
      return found
    },
    lend: (name: string, key?: unknown) => run({ kind: "lend", name, key }),
    withdraw: (name: string, key?: unknown) => run({ kind: "withdraw", name, key }),
    send: (input: Event | string, data?: unknown) =>
      run({ kind: "send", event: toEvent(input, data) }),
  }
  /** The operations that can still be answered, and the answers that running work still holds. */
  function unsettled(): unknown {
    const waits = (name: string) =>
      runs.some(({ plan, over, done }) => plan.name === name && !over && !done)
    return {
      pending: [...pending.values()].map(({ name, item, input, signal }) => ({
        name,
        item,
        input,
        aborted: signal.aborted,
      })),
      streams: [...activeStreams.values()].map(({ name, item, input }) => ({ name, item, input })),
      answers: answers
        .filter(({ name, signal }) => !signal.aborted && waits(name))
        .map(({ name, item, value }) => ({ name, item, value })),
      loans: [...loans].map(([name, loan]) => ({ name, ...loan.lent() })),
      children: [...open()].map(({ name, item, node }) => ({
        name,
        item,
        open: node.unsettled(),
      })),
    }
  }
  /** Every run that started here or below and still belongs to its visit. */
  function live(path: Path = []): { run: Run; path: Path }[] {
    return [
      ...runs.filter(({ over }) => !over).map((run) => ({ run, path })),
      ...[...open()].flatMap(({ name, item, node }) =>
        node.live([...path, item === undefined ? [name] : [name, encodeKey(item)]]),
      ),
    ]
  }
  return { control, view, read: source.read, run, choices, unsettled, live }
}

/** Start with one subscriber. The clock, tasks, and watches are controlled. */
export function simulate<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  history: NoInfer<Simulation<S, E, O, R, P, Tasks<S, E, T>, Watches<S, T>, T>["trace"]> = [],
): Simulation<S, E, O, R, P, Tasks<S, E, T>, Watches<S, T>, T> {
  return play(model, { history: history as readonly StepCommand[] }).view as unknown as Simulation<
    S,
    E,
    O,
    R,
    P,
    Tasks<S, E, T>,
    Watches<S, T>,
    T
  >
}

/** The child that made a step, from the root down. */
export type Path = readonly (readonly [name: string, key?: string])[]
/** What a machine threw. Without an event, work failed outside a step. */
export type Fault = { readonly cause: unknown; readonly event?: Event | undefined }
type StepCommand = Action | Advance | { kind: Lifecycle }
export function play<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  {
    history,
    until,
    from,
    idle,
    onBirth,
    onStep,
    recall = () => {},
    // A command throws what its machine threw, unless the caller wants to go on like a live actor.
    onError = ({ cause }) => {
      throw cause
    },
  }: {
    history: readonly StepCommand[]
    /** Called when anyone reads the time, or how the simulation came here. */
    recall?: (what: "time" | "history") => void
    until?: (view: Runtime, cut: Advance) => boolean
    /** A position to start at, without a subscriber. */
    from?: Pick<Services, "children"> & { readonly restore: Node; readonly now: number }
    /** Whether an actor begins no work of its own for now. */
    idle?: (path: Path) => boolean
    /** Called before a child reads its `initial`. */
    onBirth?: (path: Path) => void
    onStep?: (step: Transition<Snapshot, Event, unknown, unknown>, path: Path) => void
    onError?: (fault: Fault, path: Path) => void
  },
) {
  const trace: StepCommand[] = []
  const clock = virtualClock()
  if (from) clock.advance(from.now)
  let serial = 0
  let count = 0
  const root = branch(
    {
      edges: model.edges,
      read: () => app as unknown as ReturnType<Source["read"]>,
    },
    {
      serial: () => ++serial,
      step(step, path = []) {
        count++
        onStep?.(step, path)
      },
      fail: (fault, path = []) => onError(fault, path),
      birth: (path) => onBirth?.(path),
      idle: (path = []) => !!idle?.(path),
      record: (action) => trace.push(action),
      recall: () => recall("history"),
    },
  )
  const opts = {
    clock,
    onOutput: root.control.onOutput,
    ...(from && { restore: from.restore, children: from.children }),
  }
  const session = createSession(model, {
    control: root.control,
    opts: opts as unknown as Options<S, E, O, T>,
  })
  const app = expose(model, session)
  if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
    alias(root.view, session.children)
  let leave: (() => void) | undefined
  function subscribe() {
    leave ??= app.subscribe(() => {})
  }
  function pause() {
    leave?.()
    leave = undefined
  }
  if (!from) subscribe()
  function run(action: StepCommand, inspect?: (cut: Advance) => boolean) {
    if (action.kind === "advance") {
      const { through } = action
      // An advance can cover several commits, even at the same millisecond.
      // Keep one command in the trace and stop replay at the same delivered step.
      if (through !== undefined && (!Number.isSafeInteger(through) || through <= count))
        throw new RangeError("Invalid replay step")
      const end = clock.now + action.ms
      let observed = count
      let delivered = action
      clock.advance(action.ms, () => {
        if (count === through) return true
        // Chunking a long delay can wake the clock without delivering an event.
        if (!inspect || observed === count) return false
        observed = count
        // The caller visits the endpoint. Only split where this advance would continue.
        if (clock.now === end && clock.next !== end) return false
        const cut = { ...action, through: observed }
        if (!inspect(cut)) return false
        delivered = cut
        return true
      })
      if (through !== undefined && count !== through) throw new RangeError("Missing replay step")
      trace.push(delivered)
      return
    }
    if (
      action.kind === "send" ||
      action.kind === "settle" ||
      action.kind === "progress" ||
      action.kind === "watch" ||
      action.kind === "lend" ||
      action.kind === "withdraw" ||
      action.kind === "child"
    )
      return root.run(action)
    trace.push(action)
    if (action.kind === "resume") subscribe()
    else if (action.kind === "stop") {
      session.close()?.()
      leave = undefined
    } else if (action.kind === "pause") pause()
  }
  const sendKind = (kind: Lifecycle) => () => run({ kind })
  const view = Object.assign(root.view, {
    advance: (ms: number) => run({ kind: "advance", ms }),
    pause: sendKind("pause"),
    resume: sendKind("resume"),
    stop: sendKind("stop"),
  }) as Runtime["view"]
  function reading<A>(what: "time" | "history", read: () => A) {
    const get = () => (recall(what), read())
    return { get, enumerable: what === "history" }
  }
  Object.defineProperties(view, {
    trace: reading("history", () => trace),
    now: reading("time", () => clock.now),
    next: reading("time", () => clock.next),
  })
  const runtime = {
    view,
    trace,
    choices: root.choices,
    get count() {
      return count
    },
    clock,
    /**
     * Everything that decides what can still happen. Two simulations with equal situations answer
     * every later command alike, provided that `structuralKey` tells the objects in them apart.
     */
    situation: () => ({
      ...capture(app as unknown as Live),
      open: root.unsettled(),
      // Timers that are due together fire in the order in which they started.
      runs: root
        .live()
        .sort((a, b) => a.run.turn! - b.run.turn!)
        .map(({ run: { plan, key, done, due }, path }) => {
          const own = plan.asked ? (key as Ask).key : key
          return {
            path,
            name: plan.name,
            // The data decides any other key.
            key: Object(own) === own ? own : undefined,
            left: done || due === undefined ? undefined : due - clock.now,
          }
        }),
      subscribed: !!leave,
      stopped: !session[observers].lifetime,
    }),
    /** The same as `resume` and `pause` of the view, without a command in the trace. */
    subscribe,
    pause,
    /** What a component does when it unmounts. It can subscribe again. */
    unmount() {
      session.detach()?.()
      leave = undefined
    },
  }
  for (const action of history) {
    // Earlier prefixes were checked by the breadth-first search.
    run(
      action,
      until && trace.length + 1 === history.length ? (cut) => until(runtime, cut) : undefined,
    )
  }
  return runtime
}

type Runtime = {
  readonly view: ReturnType<typeof branch>["view"] & {
    readonly trace: StepCommand[]
    readonly advance: (ms: number) => void
    readonly pause: () => void
    readonly resume: () => void
    readonly stop: () => void
  }
  readonly trace: StepCommand[]
  readonly choices: ReturnType<typeof branch>["choices"]
  readonly situation: () => { readonly runs: readonly { readonly key: unknown }[] }
  readonly count: number
  readonly clock: ReturnType<typeof virtualClock>
}

type Samples<J extends Jobs> = {
  [K in Name<J>]: readonly [Answer<Value<J, K>>, ...Answer<Value<J, K>>[]]
}
type ProgressTasks<J extends Jobs> = {
  [K in Name<J> as HasPush<J[K]> extends true ? K : never]: readonly [
    PushArg<J[K]>,
    ...PushArg<J[K]>[],
  ]
}
type InteractiveWatches<W extends Streams> = {
  [K in Name<W> as StreamAnswer<W[K]> extends never ? never : K]: readonly [
    StreamAnswer<W[K]>,
    ...StreamAnswer<W[K]>[],
  ]
}
type ChildSamples<M> =
  M extends Machine<infer S, infer E, infer _O, infer _R, infer T, infer _I, infer P>
    ? Inputs<Exclude<E, { type: P }>, Tasks<S, E, T>, Watches<S, T>, T>
    : never
type Inputs<E extends Event, J extends Jobs, W extends Streams, T> = {
  readonly events: readonly Input<E>[]
  readonly tasks: Samples<J>
  /** Also explore losing each of these at any moment, and getting another one. */
  readonly resources?: readonly Loans<T>[]
} & ([keyof ProgressTasks<J>] extends [never]
  ? { readonly progress?: never }
  : { readonly progress: ProgressTasks<J> }) &
  ([keyof InteractiveWatches<W>] extends [never]
    ? { readonly watch?: never }
    : { readonly watch: InteractiveWatches<W> }) &
  ([ChildNames<T>] extends [never]
    ? {}
    : { readonly children: { readonly [N in ChildNames<T>]: ChildSamples<Member<T, N>> } })
type SampleOf<S extends Snapshot, E extends Event, T, P extends string> = Command<
  Exclude<E, { type: P }>,
  Tasks<S, E, T>,
  Watches<S, T>,
  T
>
type Exploration<A> = { readonly schedules: number } & (
  | { readonly status: "checked" }
  | { readonly status: "limited"; readonly reason: "depth" | "maxSchedules" }
  | {
      readonly status: "broken"
      readonly invariant: string
      readonly trace: readonly A[]
      readonly now: number
      readonly step: number
    }
  | { readonly status: "crashed"; readonly cause: unknown; readonly trace: readonly A[] }
)

/** Whether the time decides more than how long each timer still has to go. */
const absolute = (plans: readonly Plan[]): boolean =>
  plans.some((plan) =>
    "members" in plan
      ? plan.members.some(({ model }) => absolute(model.plans))
      : plan.kind === "timer" && plan.ms === undefined,
  )

/**
 * Breadth-first exploration of sampled public sends, pending replies and the next deadline. It goes
 * on from each situation once. An invariant that reads the history needs every way to get there.
 */
export function explore<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  options: NoInfer<
    Inputs<Exclude<E, { type: P }>, Tasks<S, E, T>, Watches<S, T>, T> & {
      readonly lifecycle?: readonly Lifecycle[]
      readonly advances?: readonly number[]
      readonly invariants: Record<
        string,
        (view: Branch<S, E, O, R, P, Tasks<S, E, T>, Watches<S, T>, T, true> & Time) => boolean
      >
      readonly depth?: number
      readonly maxSchedules?: number
    }
  >,
): Exploration<SampleOf<S, E, T, P>> {
  const { depth = 8, maxSchedules = 10000 } = options
  for (const n of [depth, maxSchedules])
    if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("Invalid exploration bound")
  type Sample = SampleOf<S, E, T, P>
  const invariants = Object.entries(options.invariants)
  const timed = absolute((model as unknown as { plans: readonly Plan[] }).plans)
  /** What the invariants read so far, beyond the situation itself. */
  const read = new Set<"time" | "history">()
  let judging = false
  // The key of a run can be an object. Data that holds this object again keeps the run, unlike data
  // that only looks the same. So once a key is an object, the search tells apart the objects that
  // outlive one simulation, such as those of a sample or the module. They turn up in two.
  let keyed = false
  const lasting = new Map<object, number>()
  const first = new WeakMap<object, number>()
  function identify(value: object) {
    const seen = first.get(value)
    if (seen === undefined) first.set(value, schedules)
    else if (seen !== schedules && !lasting.has(value)) lasting.set(value, lasting.size)
    return keyed ? lasting.get(value) : undefined
  }
  /** Grows whenever the search finds out that situations differ which looked equal before. */
  const learned = () => read.size + (keyed ? 1 + lasting.size : 0)
  let told = 0
  const skipped: Sample[][] = []
  const ends = new Set<string>()
  const cuts = new Set<string>()
  /** What is left to try, by length. The shortest go first, so a broken rule tells a short way. */
  const queue: { readonly traces: Sample[][]; at: number }[] = []
  function put(trace: Sample[]) {
    ;(queue[trace.length] ??= { traces: [], at: 0 }).traces.push(trace)
  }
  put([])
  let schedules = 0
  let limit: "depth" | "maxSchedules" | undefined
  /** Whether the search already went on from here. */
  function met(view: Runtime, cut: boolean) {
    if (read.has("history")) return false
    let key: string
    try {
      const now = timed || read.has("time") ? view.clock.now : undefined
      const situation = view.situation()
      keyed ||= situation.runs.some((run) => run.key !== undefined)
      key = structuralKey({ ...situation, now }, identify)
    } catch {
      // Some data has no structural key, such as a class instance.
      return false
    }
    // The rest of an advance follows a cut, so only an endpoint tries every advance.
    if (ends.has(key) || (cut && cuts.has(key))) return true
    ;(cut ? cuts : ends).add(key)
    return false
  }
  for (;;) {
    const level = queue.find(({ traces, at }) => at < traces.length)
    if (!level) break
    const trace = level.traces[level.at++]!
    if (schedules === maxSchedules) return { status: "limited", reason: "maxSchedules", schedules }
    schedules++
    try {
      let failure: string | undefined
      function visit(view: Runtime, cut?: Advance) {
        judging = true
        try {
          for (const [name, holds] of invariants) {
            if (!holds(view.view as unknown as Parameters<typeof holds>[0])) {
              failure = name
              return true
            }
          }
        } finally {
          judging = false
        }
        // While the clock is advancing, view.trace ends just before this command.
        // Each alternative replaces that advance with its replayable prefix.
        const prefix = cut ? [...view.trace, cut] : view.trace
        if (met(view, !!cut)) {
          skipped.push(prefix as Sample[])
          return false
        }
        function add(action: StepCommand) {
          if (prefix.length === depth) limit ??= "depth"
          else {
            const ahead = queue.slice(0, prefix.length + 2)
            const left = ahead.reduce((sum, { traces, at }) => sum + traces.length - at, 0)
            if (schedules + left >= maxSchedules) limit = "maxSchedules"
            else put([...prefix, action] as Sample[])
          }
        }
        view.choices(options as SamplesTree, add)
        // Continuing the current advance already explores the next timer in order.
        if (!cut) {
          const times = new Set(options.advances)
          if (view.clock.next !== undefined) times.add(view.clock.next - view.clock.now)
          for (const ms of times) add({ kind: "advance", ms })
        }
        for (const kind of options.lifecycle ?? []) add({ kind })
        return false
      }
      const recall = (what: "time" | "history") => {
        if (judging) read.add(what)
      }
      const run = () =>
        play(model, { history: trace as readonly StepCommand[], until: visit, recall })
      const view =
        (rawBrowser ? "production" : process.env.NODE_ENV) === "production" ? run() : mute(run)
      if (failure === undefined) visit(view)
      let shorter = false
      if (learned() > told) {
        // What it skipped can turn out to differ, so look at all of that again.
        told = learned()
        ends.clear()
        cuts.clear()
        for (const prefix of skipped.splice(0)) {
          put(prefix)
          shorter ||= prefix.length < trace.length
        }
      }
      if (failure !== undefined && shorter) put(trace)
      else if (failure !== undefined)
        return {
          status: "broken",
          invariant: failure,
          trace: view.trace as unknown as readonly Sample[],
          schedules,
          now: view.clock.now,
          step: view.count,
        }
    } catch (cause) {
      return { status: "crashed", cause, trace: trace as readonly Sample[], schedules }
    }
  }
  return limit ? { status: "limited", reason: limit, schedules } : { status: "checked", schedules }
}
