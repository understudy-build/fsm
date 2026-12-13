import { open, type Options } from "./actor.js"
import { virtualClock } from "./clock.js"
import type { Machine } from "./machine.js"
import { tagged, type Input, type Tagged, type Transition } from "./model.js"
import type { Control, Task, TasksOf } from "./work.js"

type Jobs = Record<string, Task<never, unknown>>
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
type Command<E extends Tagged, J extends Jobs> =
  | { readonly kind: "send"; readonly event: Input<E> }
  | Advance
  | { readonly kind: Lifecycle }
  | Settlement<J>

type Pending<J extends Jobs, K extends Name<J> = Name<J>> =
  K extends Name<J>
    ? {
        readonly name: K
        readonly id: number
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

export interface Simulation<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  P extends string,
  J extends Jobs,
> {
  readonly get: () => S
  readonly now: number
  readonly next: number | undefined
  readonly pending: readonly Operation<J>[]
  readonly job: <K extends Name<J>>(name: K) => Extract<Operation<J>, { name: K }>
  readonly outputs: readonly O[]
  readonly steps: readonly Transition<S, E, O, R>[]
  readonly trace: readonly Command<Exclude<E, { _tag: P }>, J>[]
  readonly send: (event: Input<Exclude<E, { _tag: P }>>) => void
  readonly advance: (ms: number) => void
  readonly pause: () => void
  readonly resume: () => void
  readonly start: () => void
  readonly stop: () => void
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
  history: NoInfer<Simulation<S, E, O, R, P, TasksOf<typeof model>>["trace"]> = [],
): Simulation<S, E, O, R, P, TasksOf<typeof model>> {
  return play(model, { history })
}

function play<S extends Tagged, E extends Tagged, O extends Tagged, R, T, I, P extends E["_tag"]>(
  model: Machine<S, E, O, R, T, I, P>,
  {
    history,
    until,
  }: {
    history: Simulation<S, E, O, R, P, TasksOf<typeof model>>["trace"]
    until?: (view: Simulation<S, E, O, R, P, TasksOf<typeof model>>, cut: Advance) => boolean
  },
) {
  type J = TasksOf<typeof model>
  type Public = Exclude<E, { _tag: P }>
  type Action = Command<Public, J>
  const trace: Action[] = []
  const outputs: O[] = []
  const steps: Transition<S, E, O, R>[] = []
  const clock = virtualClock()
  let serial = 0
  const pending = new Map<string, Operation<J>>()
  const control: Control = ({ name, input, signal, resolve, reject }) => {
    const id = ++serial
    function settle(answer: Answer<unknown>) {
      if (pending.get(name)?.id !== id) return false
      pending.delete(name)
      trace.push(settlement<J>({ name, id }, answer))
      if ("error" in answer) reject(answer.error)
      else resolve(answer.value)
      return true
    }
    const job = {
      name,
      id,
      signal,
      input,
      resolve: (value: unknown) => settle({ value }),
      reject: (error: unknown) => settle({ error }),
    }
    pending.set(name, job as Operation<J>)
    signal.addEventListener(
      "abort",
      () => {
        if (pending.get(name)?.id === id) pending.delete(name)
      },
      { once: true },
    )
  }
  const opts = {
    clock,
    onStep: (step: Transition<S, E, O, R>) => steps.push(step),
    onOutput: (output: O) => outputs.push(output),
    onError: (cause: unknown) => {
      throw cause
    },
  }
  // Controlled services replace every required binding. No external callbacks run.
  const app = open(model, { control, opts: opts as unknown as Options<S, E, O, R, T, [], never> })
  let leave: (() => void) | undefined = app.subscribe(() => {})
  function run(action: Action, inspect?: (cut: Advance) => boolean) {
    if (action.kind === "settle") {
      const job = pending.get(action.name)
      if (!job || job.id !== action.id) throw new RangeError(`No pending ${action.name} #${action.id}`)
      if ("error" in action) job.reject(action.error)
      else job.resolve(action.value)
      return
    }
    if (action.kind === "advance") {
      const { through } = action
      // An advance can cover several commits, even at the same millisecond.
      // Keep one command in the trace and stop replay at the same delivered step.
      if (through !== undefined && (!Number.isSafeInteger(through) || through <= steps.length))
        throw new RangeError("Invalid replay step")
      const end = clock.now + action.ms
      let observed = steps.length
      let delivered = action
      clock.advance(action.ms, () => {
        if (steps.length === through) return true
        // Chunking a long delay can wake the clock without delivering an event.
        if (!inspect || observed === steps.length) return false
        observed = steps.length
        // The caller visits the endpoint. Only split where this advance would continue.
        if (clock.now === end && clock.next !== end) return false
        const cut = { ...action, through: observed }
        if (!inspect(cut)) return false
        delivered = cut
        return true
      })
      if (through !== undefined && steps.length !== through) throw new RangeError("Missing replay step")
      trace.push(delivered)
      return
    }
    trace.push(action)
    switch (action.kind) {
      case "send":
        app.send(action.event)
        break
      case "start":
        app.start()
        break
      case "stop":
        app.stop()
        leave = undefined
        break
      case "pause":
        leave?.()
        leave = undefined
        break
      case "resume":
        leave ??= app.subscribe(() => {})
        break
    }
  }
  const view: Simulation<S, E, O, R, P, J> = {
    get: app.get,
    steps,
    outputs,
    trace,
    get now() {
      return clock.now
    },
    get next() {
      return clock.next
    },
    get pending() {
      return [...pending.values()]
    },
    job<K extends Name<J>>(name: K) {
      const job = pending.get(name)
      if (!job) throw new RangeError(`No pending task "${name}"`)
      return job as Extract<Operation<J>, { name: K }>
    },
    send: (event) => run({ kind: "send", event }),
    advance: (ms) => run({ kind: "advance", ms }),
    pause: () => run({ kind: "pause" }),
    resume: () => run({ kind: "resume" }),
    start: () => run({ kind: "start" }),
    stop: () => run({ kind: "stop" }),
  }
  for (const action of history) {
    // Earlier prefixes were checked by the breadth-first search.
    run(action, until && trace.length + 1 === history.length ? (cut) => until(view, cut) : undefined)
  }
  return view
}

type Samples<J extends Jobs> = {
  [K in Name<J>]: readonly [Answer<Value<J, K>>, ...Answer<Value<J, K>>[]]
}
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
  options: NoInfer<{
    readonly events: readonly Input<Exclude<E, { _tag: P }>>[]
    readonly tasks: Samples<TasksOf<typeof model>>
    readonly lifecycle?: readonly Lifecycle[]
    readonly advances?: readonly number[]
    readonly invariants: Record<
      string,
      (
        view: Pick<
          Simulation<S, E, O, R, P, TasksOf<typeof model>>,
          "get" | "now" | "steps" | "outputs"
        > & { readonly pending: readonly Pending<TasksOf<typeof model>>[] },
      ) => boolean
    >
    readonly depth?: number
    readonly maxSchedules?: number
  }>,
): Exploration<Command<Exclude<E, { _tag: P }>, TasksOf<typeof model>>> {
  const { depth = 8, maxSchedules = 10000 } = options
  for (const n of [depth, maxSchedules])
    if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("Invalid exploration bound")
  type J = TasksOf<typeof model>
  type Action = Command<Exclude<E, { _tag: P }>, J>
  const invariants = Object.entries(options.invariants)
  const queue: Action[][] = [[]]
  let schedules = 0
  let limit: "depth" | "maxSchedules" | undefined
  for (const trace of queue) {
    if (schedules === maxSchedules) return { _tag: "limited", reason: "maxSchedules", schedules }
    schedules++
    try {
      let failure: string | undefined
      function visit(view: Simulation<S, E, O, R, P, J>, cut?: Advance) {
        for (const [name, holds] of invariants) {
          if (!holds(view)) {
            failure = name
            return true
          }
        }
        // While the clock is advancing, view.trace ends just before this command.
        // Each alternative replaces that advance with its replayable prefix.
        const prefix = cut ? [...view.trace, cut] : view.trace
        function add(action: Action) {
          if (prefix.length === depth) limit ??= "depth"
          else if (queue.length === maxSchedules) limit = "maxSchedules"
          else queue.push([...prefix, action])
        }
        for (const event of options.events) {
          const tag = tagged<Exclude<E, { _tag: P }>>(event)._tag
          if (model.edges.some((edge) => edge.from === view.get()._tag && edge.event === tag))
            add({ kind: "send", event })
        }
        for (const job of view.pending)
          for (const answer of options.tasks[job.name]) add(settlement<J>(job, answer))
        // Continuing the current advance already explores the next timer in order.
        if (!cut) {
          const times = new Set(options.advances)
          if (view.next !== undefined) times.add(view.next - view.now)
          for (const ms of times) add({ kind: "advance", ms })
        }
        for (const kind of options.lifecycle ?? []) add({ kind })
        return false
      }
      const view = play(model, { history: trace, until: visit })
      if (failure === undefined) visit(view)
      if (failure !== undefined)
        return {
          _tag: "broken",
          invariant: failure,
          trace: view.trace,
          schedules,
          now: view.now,
          step: view.steps.length,
        }
    } catch (cause) {
      return { _tag: "crashed", cause, trace, schedules }
    }
  }
  return limit ? { _tag: "limited", reason: limit, schedules } : { _tag: "checked", schedules }
}
