import type { Plan } from "./activity.js"
import type { Loans } from "./borrow.js"
import type { ChildNames, Member } from "./children.js"
import { mute } from "./journal.js"
import { structuralKey } from "./key.js"
import type { Machine } from "./machine.js"
import { type Event, type Input, type Snapshot, rawBrowser } from "./model.js"
import {
  type Jobs,
  type Name,
  type Answer,
  type Value,
  type HasPush,
  type PushArg,
  type Streams,
  type StreamAnswer,
  type Command,
  type Lifecycle,
  type Branch,
  type Time,
  type Runtime,
  type Advance,
  type StepCommand,
  type SamplesTree,
  play,
} from "./play.js"
import type { Tasks, Watches } from "./work.js"

declare const process: { env: { NODE_ENV?: string } }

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
