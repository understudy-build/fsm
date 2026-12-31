import type {
  CellValues,
  Names,
  ServiceKinds,
  Source,
  Provider,
  ProviderOf,
  Service,
  Services,
} from "./activity.js"
import type { Key } from "./actor.js"
import type { Loans } from "./borrow.js"
import type { Call } from "./call.js"
import type { Bindings, ChildNames, Member, RawChildNames } from "./children.js"
import type { CheckFields, Known, StartFault, Stores } from "./direct.js"
import type { Job, Run } from "./lifetime.js"
import type { Machine } from "./machine.js"
import type {
  CheckNames,
  Edge,
  Event,
  IsKnown,
  IsVoid,
  Named,
  Problem,
  Snapshot,
  Transition,
  Variant,
} from "./model.js"
import type { Handles, Live } from "./nodes.js"
import type { Runs } from "./schedule.js"
import type { Supply } from "./slot.js"
import type { Start } from "./start.js"
import type { Request } from "./task.js"
import type { WatchRunner } from "./watch.js"

export type Notify = <A>(listener: (value: A) => void, value: A) => void
export type TaskScope<P = never> = {
  readonly signal: AbortSignal
  /**
   * Names this run of the task. A restored run keeps it, so a write that sends it as an idempotency
   * key happens once.
   */
  readonly runId: string
} & ([P] extends [never]
  ? {}
  : { readonly push: [P] extends [void] ? () => void : (value: P) => void })

// Naming Promise lets an error compare the two results instead of the two `then` methods.
export type Task<I, V, P = never> = (input: I, scope: TaskScope<P>) => Promise<V> | PromiseLike<V>
// TaskScope cannot tell whether an open P is never, but a task with `each` reports progress.
type Reporter<N, I, V, P> =
  IsKnown<N, P> extends true
    ? Task<I, V, P>
    : (
        input: I,
        scope: TaskScope & { readonly push: (value: P) => void },
      ) => Promise<V> | PromiseLike<V>
type Value<E extends Event, K extends string, V = Named<E, `${K}.done`>["data"]> =
  IsVoid<K, V> extends true ? void : V
/** What a service receives: the field that `input` names, or all the data. */
type Arg<J, D> = J extends { spec: { input: infer F extends keyof D } } ? D[F] : D
type TaskFn<
  S extends Snapshot,
  T,
  N extends string,
  F extends string = Source<T, N, "task">,
> = T[F & keyof T][N & keyof T[F & keyof T]] extends infer J
  ? ProviderOf<J> extends { item: infer K; result: infer R }
    ? (
        item: K,
        scope: { readonly id: K; readonly signal: AbortSignal; readonly runId: string },
      ) => Promise<R> | PromiseLike<R>
    : J extends Request<infer _S, infer V, infer C, infer P>
      ? C extends { each: unknown }
        ? Reporter<N, Arg<J, Variant<S, F>["data"]>, V, P>
        : Task<Arg<J, Variant<S, F>["data"]>, V>
      : never
  : never
type Provided<T, N extends string, P> = [
  Extract<CellValues<T>, { spec: Provider<unknown> }>,
] extends [never]
  ? never
  : { [K in N]: Service<T, K> extends { spec: Provider<P> } ? K : never }[N]
type ReleaseNames<T, N extends string> = Provided<T, N, { release: unknown }>
type TasksFor<S extends Snapshot, E extends Event, T, N extends string> = [N] extends [never]
  ? {}
  : { readonly [K in N]: TaskFn<S, T, K> } & ([ReleaseNames<T, N>] extends [never]
      ? {}
      : { readonly [K in ReleaseNames<T, N> as `${K}.release`]: Task<Value<E, K>, void> })
export type Tasks<S extends Snapshot, E extends Event, T> = TasksFor<S, E, T, Names<T>> & Calls<T>
type Calls<T, N extends string = Names<T, "call">> = [N] extends [never]
  ? {}
  : {
      readonly [K in N]: Service<T, K, "call"> extends Call<never, infer I, infer V>
        ? (input: I, scope: TaskScope) => Promise<V>
        : never
    }
// Service types stay total for simulation and named lookups. Only the actor's
// options make a method with a built-in implementation optional.
type Bound<T, N extends string> = Provided<T, N, { bound: true }>
export type RequiredTasks<T, N extends string = Names<T>> = [Bound<T, N>] extends [never]
  ? N
  : Exclude<N, Bound<T, N>>
type Injectable<T, N extends string = Names<T>> = [Loans<T>] extends [never]
  ? N
  : Exclude<N, Provided<T, N, { needs: unknown }>>
export type TaskOptions<
  S extends Snapshot,
  E extends Event,
  T,
  N extends string = Injectable<T>,
  B extends string = Bound<T, N>,
> = [N] extends [never]
  ? { readonly tasks?: never }
  : [B] extends [never]
    ? { readonly tasks: TasksFor<S, E, T, N> }
    : [N] extends [B]
      ? { readonly tasks?: { readonly [K in B]?: TaskFn<S, T, K> | undefined } }
      : {
          readonly tasks: TasksFor<S, E, T, Exclude<N, B>> & {
            readonly [K in B]?: TaskFn<S, T, K> | undefined
          }
        }
export type TasksOf<M> =
  M extends Machine<infer S, infer E, infer _O, infer _R, infer T, infer _I, infer _P>
    ? Tasks<S, E, T>
    : never

type WatchFn<
  S extends Snapshot,
  T,
  N extends string,
  F extends string = Source<T, N, "watch">,
> = T[F & keyof T][N & keyof T[F & keyof T]] extends infer J
  ? ProviderOf<J> extends {
      watch: true
      value: infer V
      each: infer HasEach extends boolean
      fail: infer HasFail extends boolean
      key: infer K
    }
    ? WatchRunner<
        Variant<S, F>["data"],
        [K] extends [never] ? Arg<J, Variant<S, F>["data"]> : K,
        V,
        HasEach,
        HasFail,
        K
      >
    : never
  : never
type WatchesFor<S extends Snapshot, T, N extends string> = [N] extends [never]
  ? {}
  : { readonly [K in N]: WatchFn<S, T, K> }
export type Watches<S extends Snapshot, T> = WatchesFor<S, T, Names<T, "watch">>
export type RequiredWatches<T, N extends string = Names<T, "watch">> = [N] extends [never]
  ? never
  : {
      [K in N]: Service<T, K, "watch"> extends { spec: Provider<{ bound: true }> } ? never : K
    }[N]
export type WatchOptions<S extends Snapshot, T, N extends string = RequiredWatches<T>> = [
  N,
] extends [never]
  ? { readonly watch?: never }
  : { readonly watch: WatchesFor<S, T, N> }
export type WatchesOf<M> =
  M extends Machine<infer S, infer _E, infer _O, infer _R, infer T, infer _I, infer _P>
    ? Watches<S, T>
    : never

// Reject misspelled keys across nested options while preserving contextual typing.
export type OptionKeys =
  | "clock"
  | "maxSteps"
  | "onError"
  | "initial"
  | "restore"
  | "resources"
  | "tasks"
  | "watch"
  | "children"
  | "onOutput"
type ChildOptionKeys =
  | "resources"
  | "tasks"
  | "watch"
  | "onOutput"
  | "children"
  | "initial"
  | "onError"
type TaskKeyNames<T, N extends string = Injectable<T>> = [N] extends [never]
  ? never
  : N | `${ReleaseNames<T, N>}.release`
type CheckKeyProp<C, K extends keyof C, Allowed extends string> = {
  readonly [P in K]?: CheckNames<NonNullable<C[P]>, P extends "tasks" ? "task" : "watch", Allowed>
}
type CheckChildEntry<CC, M> =
  M extends Machine<infer CS, infer _CE, infer _CO, infer _CR, infer CT, infer _CI, infer _CP>
    ? CheckNested<CC, CS, CT, ChildOptionKeys>
    : unknown
type CheckChildrenProp<C, T> = "children" extends keyof C
  ? [C["children"]] extends [undefined]
    ? unknown
    : NonNullable<C["children"]> extends infer CC
      ? ChildNames<T> extends infer CN extends string
        ? CheckNames<CC, "child", CN> & {
            readonly [N in keyof CC & CN]: CheckChildEntry<NonNullable<CC[N]>, Member<T, N>>
          } extends infer Checked
          ? { readonly children?: Checked }
          : unknown
        : unknown
      : unknown
  : unknown
type CheckNested<C, S extends Snapshot, T, Allowed extends string> = [keyof C] extends [never]
  ? unknown
  : CheckNames<C, "option", Allowed> &
      ("tasks" extends keyof C
        ? CheckKeyProp<C, "tasks", TaskKeyNames<T>> & CheckResults<NonNullable<C["tasks"]>, T>
        : unknown) &
      ("watch" extends keyof C ? CheckKeyProp<C, "watch", RequiredWatches<T>> : unknown) &
      ("resources" extends keyof C
        ? { readonly resources?: CheckNames<NonNullable<C["resources"]>, "resource", Loans<T>> }
        : unknown) &
      ("children" extends keyof C ? CheckChildrenProp<C, T> : unknown) &
      ("initial" extends keyof C ? CheckInitial<StartFault<S, T, C["initial"]>> : unknown)
// A bare `done` stores what the service returns, so that value follows the rule for a mapper's result.
type StoredTasks<T, N extends string = Names<T>> = {
  [K in N]: Service<T, K> extends { readonly spec: { readonly done: infer D } }
    ? true extends Stores<T, D>
      ? K
      : never
    : never
}[N]
type Settled<J> = J extends { readonly result?: (source: never) => infer V } ? V : never
type ResultFault<V, F> = F extends (...args: never[]) => PromiseLike<infer R>
  ? Known<CheckFields<F, V, R>>
  : never
type CheckResults<C, T, N extends string = StoredTasks<T>> = [N] extends [never]
  ? unknown
  : {
      readonly tasks?: {
        readonly [K in N & keyof C]: ResultCheck<ResultFault<Settled<Service<T, K>>, C[K]>>
      }
    }
type ResultCheck<Fault> = [Fault] extends [never] ? unknown : Fault
type CheckInitial<Fault> = { readonly initial?: ResultCheck<Fault> }
type Supplied<C, K extends string> = Exclude<C[K & keyof C], undefined>
type StartConflict = "Choose either 'initial' for a fresh start or 'restore' for a saved position"
// Point at initial so the error doesn't print the saved tree. An untyped
// initial would absorb the error, so check the options themselves in that case.
type StartOptions<C, Opts> = [Supplied<C, "initial">] extends [never]
  ? Opts
  : [Supplied<C, "restore">] extends [never]
    ? Opts
    : unknown extends Supplied<C, "initial">
      ? Problem<StartConflict>
      : Omit<Opts, "initial"> & { readonly initial: Problem<StartConflict> }
export type CheckOptions<C, S extends Snapshot, T, Extra extends string, Opts> = C extends unknown
  ? StartOptions<C, Opts> & CheckNested<C, S, T, OptionKeys | Extra>
  : never

// A machine without tasks takes an empty record, like one whose last task was just removed.
type Empty = { readonly [name: string]: never }
export type ServiceOptions<
  S extends Snapshot,
  E extends Event,
  T,
  K extends string = ServiceKinds<T>,
> = [K] extends [never]
  ? { readonly tasks?: Empty; readonly watch?: never; readonly children?: never }
  : [K] extends ["task"]
    ? TaskOptions<S, E, T> & {
        readonly watch?: never
        readonly children?: never
      }
    : ("task" extends K ? TaskOptions<S, E, T> : { readonly tasks?: Empty }) &
        ("watch" extends K ? WatchOptions<S, T> : { readonly watch?: never }) &
        ([Extract<K, "child" | "join" | "parallel">] extends [never]
          ? { readonly children?: never }
          : Bindings<T, S, RawChildNames<T>>)

/** What a job may use of the session that runs it. */
export interface Host {
  readonly get: () => Snapshot
  readonly opts: (Services & { readonly clock?: Clock | undefined }) | undefined
  readonly control: Control | undefined
  readonly report: (cause: unknown) => void
  readonly notify: Notify
  readonly handles: Handles
  readonly running: () => boolean
}

/** What work may ask of the scheduler that runs it. */
export interface Scheduler {
  /** Start a run, unless it started, ended or has to wait for its turn. */
  readonly begin: (run: Run) => void
  /** Deliver for a run. Once `stale`, even a reply that waits for its turn counts for nothing. */
  readonly replies: (run: Run, stale?: (stream?: true) => boolean) => Launch["send"]
}

export interface Launch {
  readonly run: Run
  readonly signal: AbortSignal
  /** A stream can reply many times. Any other reply spends the run. */
  readonly send: (event: Event, stream?: true) => void
  /** Hears that the run is spent without a reply. */
  readonly end?: () => void
}
/** Hears of each commit once it replaced the runs. They start in the order of the map. */
export type Commit = {
  readonly after: (() => void)[]
  readonly runs: Runs<Job, Run>
  readonly starts: readonly Start[] | undefined
}
export type Binding = { readonly host: Host; readonly scheduler: Scheduler }
/** Start one run of a job. */
export type Launcher = ((data: unknown, launch: Launch) => void) & {
  /** Whether the run cannot start yet. Whoever holds it back begins it again. */
  readonly hold?: (run: Run) => boolean
  readonly committed?: (commit: Commit) => void
}

export interface Control {
  /** Keep the actor from beginning any work of its own. */
  readonly idle?: boolean
  child(
    name: string,
    source: {
      edges: readonly Edge<Snapshot, Event>[]
      read: () => (Live & { attempt: (event: Event) => unknown }) | undefined
    },
    item?: Key,
  ): Control
  onStep(step: Transition<Snapshot, Event, unknown, unknown>): void
  onOutput(output: unknown): void
  /** A run started. The object keeps telling how far it is. */
  began(run: Run): void
  /** Lend a stand-in for what the machine names. */
  supply(name: string): Supply<unknown, unknown>
  /** What the machine threw, and the event that it cancelled. */
  onError(cause: unknown, event?: Event): void
  task(operation: {
    name: string
    input: unknown
    item?: string | number
    detached?: true
    signal: AbortSignal
    push?: ((value: unknown) => void) | undefined
    resolve: (value: unknown) => void
    reject: (error: unknown) => void
  }): void
  watch(stream: {
    name: string
    input: unknown
    item?: Key
    signal: AbortSignal
    push?: ((value: unknown) => void) | undefined
    fail?: ((error: unknown) => void) | undefined
  }): void
}

const maxDelay = 2_147_483_647
export interface Clock {
  readonly now?: number
  readonly schedule: (ms: number, fire: () => void) => () => void
}

const system: Clock = {
  schedule(ms, fire) {
    const timer = setTimeout(fire, ms)
    return () => clearTimeout(timer)
  },
}

export function schedule(
  ms: number,
  {
    signal,
    fire,
    clock = system,
  }: { signal: AbortSignal; fire: () => void; clock: Clock | undefined },
) {
  if (Number.isNaN(ms) || ms < 0) throw new RangeError(`Invalid delay: ${ms} ms`)
  if (signal.aborted || ms === Infinity) return () => {}
  let clear: (() => void) | undefined
  function cancel() {
    clear?.()
    clear = undefined
    signal.removeEventListener("abort", cancel)
  }
  function arm(left: number) {
    clear = clock.schedule(Math.min(maxDelay, left), () => {
      if (left > maxDelay) arm(left - maxDelay)
      else {
        cancel()
        if (!signal.aborted) fire()
      }
    })
  }
  arm(ms)
  if (signal.aborted) cancel()
  else signal.addEventListener("abort", cancel, { once: true })
  return cancel
}

export function now(clock: Clock | undefined) {
  return clock?.now ?? Date.now()
}

/** One turn on a clock. Overdue timers trade their turns, so that the oldest one takes the first. */
type Turn = { timer?: Overdue | undefined; cancel?: () => void }
type Overdue = { readonly due: number; readonly fire: () => void; turn: Turn }
/** The timers that wait on each clock, the oldest first. */
const overdue = new WeakMap<Clock, Overdue[]>()

/**
 * Fire a timer whose moment has passed, as after a restart. All that share a clock fire in the
 * order of their moments, whichever machine, region or child they belong to.
 */
export function catchUp(
  { due, signal, fire }: { due: number; signal: AbortSignal; fire: () => void },
  clock: Clock = system,
) {
  const waiting = overdue.get(clock) ?? []
  overdue.set(clock, waiting)
  const turn: Turn = {}
  const timer: Overdue = { due, fire, turn }
  turn.timer = timer
  function leave() {
    const index = waiting.indexOf(timer)
    if (index < 0) return
    waiting.splice(index, 1)
    timer.turn.timer = undefined
    timer.turn.cancel?.()
  }
  // Of two with the same moment, the one that came first goes first.
  let place = waiting.length
  while (place && waiting[place - 1]!.due > due) place--
  waiting.splice(place, 0, timer)
  signal.addEventListener("abort", leave, { once: true })
  try {
    turn.cancel = clock.schedule(0, () => {
      const holder = turn.timer
      if (!holder) return
      const first = waiting.shift()!
      holder.turn = first.turn
      holder.turn.timer = holder
      turn.timer = undefined
      first.fire()
    })
  } catch (cause) {
    leave()
    throw cause
  }
}
