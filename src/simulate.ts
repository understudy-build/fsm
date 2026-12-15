import type { ChildNames, Member } from "./child.js"
import { open, type Options } from "./actor.js"
import { virtualClock } from "./clock.js"
import type { Machine } from "./machine.js"
import { invalid, tagged, type Input, type Tagged, type Transition } from "./model.js"
import type { Control, Task, Tasks } from "./work.js"

type Jobs = Record<string, (...args: never[]) => PromiseLike<unknown>>
type Name<J> = keyof J & string
type Value<J extends Jobs, K extends Name<J>> = Awaited<ReturnType<J[K]>>
type Answer<V> =
  | { readonly value: V; readonly error?: never }
  | { readonly error: unknown; readonly value?: never }
type Settlement<J extends Jobs> = {
  [K in Name<J>]: { readonly kind: "settle"; readonly name: K; readonly id: number } & Answer<
    Value<J, K>
  >
}[Name<J>]
type Advance = { readonly kind: "advance"; readonly ms: number; readonly through?: number }
type Lifecycle = "pause" | "resume" | "start" | "stop"
type Local<E extends Tagged, J extends Jobs, T> =
  | { readonly kind: "send"; readonly event: Input<E> }
  | Settlement<J>
  | {
      [N in ChildNames<T>]: {
        readonly kind: "child"
        readonly name: N
        readonly id: number
        readonly command: ChildCommand<Member<T, N>>
      }
    }[ChildNames<T>]
type ChildCommand<M> =
  M extends Machine<infer S, infer E, infer _O, infer _R, infer T, infer _I, infer P>
    ? Local<Exclude<E, { _tag: P }>, Tasks<S, E, T>, T>
    : never
type Command<E extends Tagged, J extends Jobs, T> =
  | Local<E, J, T>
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
  }
}[Name<J>]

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

type ChildView<M, Inspect extends boolean> =
  M extends Machine<infer S, infer E, infer O, infer R, infer T, infer _I, infer P>
    ? Branch<S, E, O, R, P, Tasks<S, E, T>, T, Inspect>
    : never

type Selection<Task extends Jobs[string]> = Parameters<Task>[1] extends { id: infer I } ? [item: I] : []
type Branch<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  P extends string,
  J extends Jobs,
  T,
  Inspect extends boolean,
> = {
  readonly get: () => S
  readonly outputs: readonly O[]
  readonly steps: readonly Transition<S, E, O, R>[]
  readonly children: { readonly [N in ChildNames<T>]?: ChildView<Member<T, N>, Inspect> }
} & (Inspect extends true
  ? { readonly pending: readonly Pending<J>[] }
  : {
      readonly pending: readonly Operation<J>[]
      readonly job: <K extends Name<J>, const A extends Selection<J[K]>>(
        name: K,
        ...args: A
      ) => Extract<Operation<J>, { name: K }> &
        (A extends [infer I] ? { readonly input: I; readonly item: I } : {})
      readonly send: (event: Input<Exclude<E, { _tag: P }>>) => void
    })

type Time = { readonly now: number; readonly next: number | undefined }
export type Simulation<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  P extends string,
  J extends Jobs,
  T = {},
> = Branch<S, E, O, R, P, J, T, false> &
  Time & {
    readonly trace: readonly Command<Exclude<E, { _tag: P }>, J, T>[]
    readonly advance: (ms: number) => void
    readonly pause: () => void
    readonly resume: () => void
    readonly start: () => void
    readonly stop: () => void
  }

type Action =
  | { kind: "send"; event: Tagged | string }
  | Settlement<Jobs>
  | { kind: "child"; name: string; id: number; command: Action }
type SamplesTree = {
  events: readonly (Tagged | string)[]
  tasks: Record<string, readonly Answer<unknown>[]>
  children?: Record<string, SamplesTree>
}
type Source = Parameters<Control["child"]>[1]

// Each child activation owns its pending jobs. Wrap commands at every boundary
// so replay cannot deliver them to another sibling or a replacement visit.
function branch(
  source: Source,
  session: {
    record: (action: Action) => void
    serial: () => number
    step: () => void
  },
) {
  const pending = new Map<number, Operation<Record<string, Task<unknown, unknown>>>>()
  const children = new Map<string, { id: number; node: ReturnType<typeof branch> }>()
  const outputs: Tagged[] = []
  const steps: Transition<Tagged, Tagged, Tagged, unknown>[] = []
  const control: Control = {
    onStep(step) {
      session.step()
      steps.push(step)
    },
    onOutput(output) {
      outputs.push(output)
    },
    child(name, child) {
      const id = session.serial()
      const node = branch(
        { ...child, read: () => (children.get(name)?.id === id ? child.read() : undefined) },
        {
          ...session,
          record: (command) => session.record({ kind: "child", name, id, command }),
        },
      )
      children.set(name, { id, node })
      return node.control
    },
    task({ name, input, signal, resolve, reject, item, detached }) {
      const id = session.serial()
      function settle(answer: Answer<unknown>) {
        if (!pending.delete(id)) return false
        session.record(settlement<Jobs>({ name, id }, answer))
        if ("error" in answer) reject(answer.error)
        else resolve(answer.value)
        return true
      }
      pending.set(id, {
        ...(item === undefined ? {} : { item }),
        name,
        id,
        signal,
        input,
        resolve: (value) => settle({ value }),
        reject: (error) => settle({ error }),
      })
      if (!detached) signal.addEventListener("abort", () => pending.delete(id), { once: true })
    },
  }
  function active() {
    const app = source.read()
    if (!app) throw new RangeError("Inactive child")
    return app
  }
  function run(action: Action): void {
    if (action.kind === "child") {
      const child = children.get(action.name)
      if (!child || child.id !== action.id || !child.node.read())
        throw new RangeError(`No active child ${action.name} #${action.id}`)
      return child.node.run(action.command)
    }
    if (action.kind === "settle") {
      const job = pending.get(action.id)
      if (!job || job.name !== action.name)
        throw new RangeError(`No pending ${action.name} #${action.id}`)
      if ("error" in action) job.reject(action.error)
      else job.resolve(action.value)
      return
    }
    active().send(tagged<Tagged>(action.event))
    session.record(action)
  }
  function choices(samples: SamplesTree, add: (action: Action) => void): void {
    const app = source.read()
    if (!app) return
    const current = app.get()._tag
    for (const event of samples.events) {
      const tag = typeof event === "string" ? event : event._tag
      if (source.edges.some((edge) => edge.from === current && edge.event === tag))
        add({ kind: "send", event })
    }
    for (const job of pending.values())
      for (const answer of samples.tasks[job.name]!) add(settlement<Jobs>(job, answer))
    for (const [name, { id, node }] of children)
      if (node.read()) {
        const child = samples.children?.[name]
        if (!child) invalid("Missing samples for child " + name)
        node.choices(child, (command) => add({ kind: "child", name, id, command }))
      }
  }
  const view = {
    get: () => active().get(),
    steps,
    outputs,
    get children(): Record<string, unknown> {
      const active: Record<string, unknown> = Object.create(null)
      for (const [name, { node }] of children) if (node.read()) active[name] = node.view
      return active
    },
    get pending() {
      return [...pending.values()]
    },
    job(name: string, item?: string | number) {
      let found: Operation<Record<string, Task<unknown, unknown>>> | undefined
      for (const job of pending.values()) if (job.name === name && job.item === item) found = job
      if (!found) throw new RangeError(`No pending task "${name}"`)
      return found
    },
    send: (event: Tagged | string) => run({ kind: "send", event }),
  }
  return { control, view, read: source.read, run, choices }
}

/** Start with one subscriber. Only the clock and task services are controlled. */
export function simulate<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
>(
  model: Machine<S, E, O, R, T, I, P>,
  history: NoInfer<Simulation<S, E, O, R, P, Tasks<S, E, T>, T>["trace"]> = [],
): Simulation<S, E, O, R, P, Tasks<S, E, T>, T> {
  return play(model, { history: history as readonly StepCommand[] }).view as unknown as Simulation<
    S,
    E,
    O,
    R,
    P,
    Tasks<S, E, T>,
    T
  >
}

type StepCommand = Action | Advance | { kind: Lifecycle }
function play<S extends Tagged, E extends Tagged, O extends Tagged, R, T, I, P extends E["_tag"]>(
  model: Machine<S, E, O, R, T, I, P>,
  {
    history,
    until,
  }: {
    history: readonly StepCommand[]
    until?: (view: Runtime, cut: Advance) => boolean
  },
) {
  const trace: StepCommand[] = []
  const clock = virtualClock()
  let serial = 0
  let count = 0
  const root = branch(
    {
      edges: model.edges,
      read: () => app as unknown as { get: () => Tagged; send: (event: Tagged) => unknown },
    },
    {
      serial: () => ++serial,
      step: () => count++,
      record: (action) => trace.push(action),
    },
  )
  const opts = {
    clock,
    onStep: root.control.onStep,
    onOutput: root.control.onOutput,
    onError: (cause: unknown) => {
      throw cause
    },
  }
  const app = open(model, {
    control: root.control,
    opts: opts as unknown as Options<S, E, O, R, T, [], never>,
  })
  let leave: (() => void) | undefined = app.subscribe(() => {})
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
    if (action.kind === "send" || action.kind === "settle" || action.kind === "child")
      return root.run(action)
    trace.push(action)
    if (action.kind === "start") app.start()
    else if (action.kind === "resume") leave ??= app.subscribe(() => {})
    else if (action.kind === "stop") {
      app.stop()
      leave = undefined
    } else if (action.kind === "pause") {
      leave?.()
      leave = undefined
    }
  }
  const sendKind = (kind: Lifecycle) => () => run({ kind })
  const view = Object.assign(root.view, {
    trace,
    advance: (ms: number) => run({ kind: "advance", ms }),
    pause: sendKind("pause"),
    resume: sendKind("resume"),
    start: sendKind("start"),
    stop: sendKind("stop"),
  })
  Object.defineProperties(view, { now: { get: () => clock.now }, next: { get: () => clock.next } })
  const runtime = {
    view,
    trace,
    choices: root.choices,
    get count() {
      return count
    },
    clock,
  }
  for (const action of history) {
    // Earlier prefixes were checked by the breadth-first search.
    run(action, until && trace.length + 1 === history.length ? (cut) => until(runtime, cut) : undefined)
  }
  return runtime
}

type Runtime = {
  readonly view: ReturnType<typeof branch>["view"] & {
    readonly trace: StepCommand[]
    readonly advance: (ms: number) => void
    readonly pause: () => void
    readonly resume: () => void
    readonly start: () => void
    readonly stop: () => void
  }
  readonly trace: StepCommand[]
  readonly choices: ReturnType<typeof branch>["choices"]
  readonly count: number
  readonly clock: ReturnType<typeof virtualClock>
}

type Samples<J extends Jobs> = {
  [K in Name<J>]: readonly [Answer<Value<J, K>>, ...Answer<Value<J, K>>[]]
}
type ChildSamples<M> =
  M extends Machine<infer S, infer E, infer _O, infer _R, infer T, infer _I, infer P>
    ? Inputs<Exclude<E, { _tag: P }>, Tasks<S, E, T>, T>
    : never
type Inputs<E extends Tagged, J extends Jobs, T> = {
  readonly events: readonly Input<E>[]
  readonly tasks: Samples<J>
} & ([ChildNames<T>] extends [never]
  ? {}
  : { readonly children: { readonly [N in ChildNames<T>]: ChildSamples<Member<T, N>> } })
type Exploration<A> = { readonly schedules: number } & (
  | { readonly _tag: "checked" }
  | { readonly _tag: "limited"; readonly reason: "depth" | "maxSchedules" }
  | {
      readonly _tag: "broken"
      readonly invariant: string
      readonly trace: readonly A[]
      readonly now: number
      readonly step: number
    }
  | { readonly _tag: "crashed"; readonly cause: unknown; readonly trace: readonly A[] }
)

/** Breadth-first exploration of sampled public sends, pending replies and the next deadline.
 * Preserve distinct histories even at identical states: their remaining work can differ. */
export function explore<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
>(
  model: Machine<S, E, O, R, T, I, P>,
  options: NoInfer<
    Inputs<Exclude<E, { _tag: P }>, Tasks<S, E, T>, T> & {
      readonly lifecycle?: readonly Lifecycle[]
      readonly advances?: readonly number[]
      readonly invariants: Record<
        string,
        (view: Branch<S, E, O, R, P, Tasks<S, E, T>, T, true> & Time) => boolean
      >
      readonly depth?: number
      readonly maxSchedules?: number
    }
  >,
): Exploration<Command<Exclude<E, { _tag: P }>, Tasks<S, E, T>, T>> {
  const { depth = 8, maxSchedules = 10000 } = options
  for (const n of [depth, maxSchedules])
    if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("Invalid exploration bound")
  type J = Tasks<S, E, T>
  type Sample = Command<Exclude<E, { _tag: P }>, J, T>
  const invariants = Object.entries(options.invariants)
  const queue: Sample[][] = [[]]
  let schedules = 0
  let limit: "depth" | "maxSchedules" | undefined
  for (const trace of queue) {
    if (schedules === maxSchedules) return { _tag: "limited", reason: "maxSchedules", schedules }
    schedules++
    try {
      let failure: string | undefined
      function visit(view: Runtime, cut?: Advance) {
        for (const [name, holds] of invariants) {
          if (!holds(view.view as unknown as Parameters<typeof holds>[0])) {
            failure = name
            return true
          }
        }
        // While the clock is advancing, view.trace ends just before this command.
        // Each alternative replaces that advance with its replayable prefix.
        const prefix = cut ? [...view.trace, cut] : view.trace
        function add(action: StepCommand) {
          if (prefix.length === depth) limit ??= "depth"
          else if (queue.length === maxSchedules) limit = "maxSchedules"
          else queue.push([...prefix, action] as Sample[])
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
      const view = play(model, { history: trace as readonly StepCommand[], until: visit })
      if (failure === undefined) visit(view)
      if (failure !== undefined)
        return {
          _tag: "broken",
          invariant: failure,
          trace: view.trace as unknown as readonly Sample[],
          schedules,
          now: view.clock.now,
          step: view.count,
        }
    } catch (cause) {
      return { _tag: "crashed", cause, trace: trace as readonly Sample[], schedules }
    }
  }
  return limit ? { _tag: "limited", reason: limit, schedules } : { _tag: "checked", schedules }
}
