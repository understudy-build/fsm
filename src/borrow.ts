import {
  activation,
  home,
  implementation,
  reply,
  request,
  single,
  type Branches,
  type CellValues,
  type Choice,
  type Context,
  type Field,
  type Kinds,
  type Need,
  type Outcome,
  type Provider,
  type Request,
  type Spec,
  type TaskPlan,
} from "./activity.js"
import type { DataType } from "./author.js"
import type { Route } from "./edge.js"
import { expand } from "./graph.js"
import { call as startCalls, lend } from "./lending.js"
import { manage, type Run } from "./lifetime.js"
import { blame } from "./loan.js"
import { bind, invalid, message, runtime, type Fits, type Say } from "./model.js"
import type { Supply } from "./slot.js"
import { stream, type Stream, type WatchChannel } from "./watch.js"
import type { TaskScope } from "./work.js"

/**
 * Why borrowed work failed. `unavailable` means that a call found nothing to act on, so it did not start.
 * After `lost` nobody knows whether the work took effect.
 */
export type Fault = { readonly kind: "lost" } | { readonly kind: "failed"; readonly cause: unknown }
/** Several calls can be open at once, so a failure carries the input of its own. */
export type CallFault<I = unknown> = ({ readonly kind: "unavailable" } | Fault) & {
  readonly input: I
}
type Failed<I> = Extract<CallFault<I>, { readonly kind: "failed" }>

/** One thing that the machine names and its owner lends. */
export type Needed<N = string, V = unknown, K = unknown> = {
  readonly name: N
  readonly value: V
  readonly key: K
}
type Key<K, I> = [K] extends [never]
  ? { readonly at?: never }
  : { /** Which one to borrow. */ readonly at: (input: I) => K }

/** A one-off effect that a step starts with `f.start`. */
export interface Call<in S, in I, out V, out R = unknown> {
  readonly [expand]: (context: never) => void
  readonly kind: "call"
  readonly spec: R
  readonly source?: (state: S) => void
  readonly takes?: (input: I) => void
  readonly result?: () => V
}
type CallSpec<S, I, V, F> = {
  /** Calls with one key are one intent: a new one replaces the last. By default they all are. */
  readonly key?: (input: I) => unknown
  readonly done?: Choice<S, V>
  /** Without it, a failure goes to `onError`. */
  readonly fail?: Choice<S, F>
}
// A list of branches also has a map method. An overload with a single route gives its mapper the
// result of the function in the same call, as `run` does.
type Mapped<S, V, D> = { readonly done: Route<NoInfer<S>, V, string | null, D> }

type Doing<I, V> = (input: I, scope: TaskScope) => V | PromiseLike<V>
/** Declare a one-off effect of a state. It starts when a step asks, instead of when the state is entered. */
export function call<S, I, V>(run: Doing<I, V>): Call<S, I, V, {}>
export function call<S, I, V, const D, const R>(
  run: Doing<I, V>,
  spec: Mapped<S, V, D> & Spec<Omit<CallSpec<S, NoInfer<I>, V, Failed<NoInfer<I>>>, "done">, R>,
): Call<S, I, V, R & Provider<{ failure: Failed<I> }>>
export function call<S, I, V, const R>(
  run: Doing<I, V>,
  spec: Spec<CallSpec<S, NoInfer<I>, NoInfer<V>, Failed<NoInfer<I>>>, R>,
): Call<S, I, V, R & Provider<{ failure: Failed<I> }>>
export function call(run: unknown, spec?: unknown): unknown {
  return declare(run, spec)
}

/** Run a job whose failures are typed. A call works on what its step gave it. */
const bindFault: TaskPlan[typeof bind] = function (this: TaskPlan, host) {
  const start = single.call(this, host)
  const { asked, fail } = this
  return (data, launch) => {
    const { run, send } = launch
    start(asked ? run.input : data, {
      ...launch,
      send(event, stream) {
        const cause = event.data
        send(
          event.type === fail ? message(fail, blame(run, { kind: "failed", cause })) : event,
          stream,
        )
      },
    })
  }
}

type Asked = {
  when?: (data: unknown) => boolean
  key?: (input: unknown) => unknown
  done?: Outcome
  fail?: Outcome
}
function declare(run: unknown, spec: unknown = {}, needs?: Need) {
  if (typeof run !== "function") invalid("A call needs a function")
  return {
    kind: "call",
    spec,
    [expand](context: Context) {
      const { name, scope, jobs } = context
      const { when, key, done, fail } = spec as Asked
      if (done !== undefined) reply(context, { event: name + ".done", carries: true, choice: done })
      if (fail !== undefined)
        reply(context, { event: name + ".fail", carries: false, choice: fail })
      if (scope?.size) return
      jobs.push(
        Object.freeze({
          ...home(context),
          name,
          kind: "task",
          asked: startCalls,
          ...(needs && { needs, when }),
          [runtime]: manage,
          [bind]: bindFault,
          [implementation]: run,
          input: undefined,
          key,
          done: done === undefined ? undefined : name + ".done",
          fail: fail === undefined ? undefined : name + ".fail",
          onUnsubscribe: "cancel",
        }),
      )
    },
  }
}

type RunSpec<S, V> = {
  readonly when?: (data: S) => boolean
  readonly key?: (data: S) => unknown
  readonly done: Choice<S, V>
  readonly fail: Choice<S, Fault>
  /**
   * What losing the resource does to a request in flight. By default it fails as `lost`, because sending
   * it again could apply it twice. Choose `restart` for a request that is safe to repeat. It keeps its runId.
   */
  readonly onLoss?: "fail" | "restart"
}
type WatchSpec<S> = {
  readonly when?: (data: S) => boolean
  readonly key?: (data: S) => unknown
  /** Without it, a failure goes to `onError`. */
  readonly fail?: Choice<S, unknown>
}
type InputOf<S, F> = [F] extends [never] ? S : S[F & keyof S]
type Input<S, F> = { readonly input?: F & Field<S> }
type With<I> = { /** What the declaration selects with `input`. */ readonly input: I }
type Cleanup = void | (() => void)

/**
 * Something that a machine works with and never owns, such as a connection or a node on the page. Work
 * receives it first. All that the machine brings follows in a second argument.
 */
export interface Resource<N extends string, V, K = never> {
  readonly name: N
  /** Keep a subscription while the state lasts. Each replacement gets a subscription of its own. */
  readonly watch: <Value = void>() => Hearing<N, V, K, Value> &
    // Without `each` there is no push. Only a subscription that promises no values can leave it out.
    ([Value] extends [void] ? Holding<N, V, K> : unknown)
  /** Run one request while the state lasts. It waits until there is something to run it on. */
  readonly run: Running<N, V, K>
  /** Do one thing now, when a step starts it. It never waits: with nothing there it fails. */
  readonly call: Calling<N, V, K>
}
type Watched<S, Value, R, HasEach extends boolean, Needs> = Stream<
  S,
  Value,
  R &
    Provider<{
      watch: true
      bound: true
      value: Value
      each: HasEach
      fail: R extends { readonly fail: unknown } ? true : false
      key: never
      failure: unknown
      needs: Needs
    }>
>
type Hearing<N extends string, V, K, Value> = <S, const R, const F extends Field<S> = never>(
  run: (
    value: V,
    channel: WatchChannel<S, Value, true, true> & With<InputOf<S, F>>,
  ) => Cleanup | PromiseLike<Cleanup>,
  spec: Spec<WatchSpec<S> & { readonly each: Choice<S, Value> } & Key<K, InputOf<S, F>>, R> &
    Input<S, F>,
) => Watched<S, Value, R, true, Needed<N, V, K>>
type Holding<N extends string, V, K> = <S, const R, const F extends Field<S> = never>(
  run: (
    value: V,
    channel: WatchChannel<S, void, false, true> & With<InputOf<S, F>>,
  ) => Cleanup | PromiseLike<Cleanup>,
  spec: Spec<WatchSpec<S> & { readonly each?: never } & Key<K, InputOf<S, F>>, R> & Input<S, F>,
) => Watched<S, void, R, false, Needed<N, V, K>>

type Asking<V, I, V2> = (value: V, scope: TaskScope & With<I>) => PromiseLike<V2>
type Running<N extends string, V, K> = {
  <S, V2, const D, const R, const F extends Field<S> = never>(
    run: Asking<V, InputOf<S, F>, V2>,
    spec: Mapped<S, V2, D> &
      Spec<Omit<RunSpec<S, V2>, "done"> & Key<K, InputOf<S, F>>, R> &
      Input<S, F>,
  ): Request<S, V2, R & Provider<{ bound: true; failure: Fault; needs: Needed<N, V, K> }>>
  <S, V2, const R, const F extends Field<S> = never>(
    run: Asking<V, InputOf<S, F>, V2>,
    spec: Spec<RunSpec<S, NoInfer<V2>> & Key<K, InputOf<S, F>>, R> & Input<S, F>,
  ): Request<S, V2, R & Provider<{ bound: true; failure: Fault; needs: Needed<N, V, K> }>>
}

type Acting<V, I, V2> = (value: V, scope: TaskScope & With<NoInfer<I>>) => V2 | PromiseLike<V2>
/** A call that ignores an absent resource never fails as `unavailable`. */
type Missed<I, U> = [U] extends [never]
  ? CallFault<I>
  : Exclude<CallFault<I>, { readonly kind: "unavailable" }>
type Moment<S, I, V, K, U> = CallSpec<S, I, V, Missed<I, U>> & {
  /** Whether the data still asks for this when the call is about to run. If not, nothing happens. */
  readonly when?: (data: S) => boolean
} & Key<K, I>
type Asks<I, U> = {
  /** What a step gives to the call, as `f.data<T>`. Without it, a step starts the call by name alone. */
  readonly input?: DataType<I>
  /** Drop the call when nothing is there, instead of failing. */
  readonly unavailable?: U
}
type Calling<N extends string, V, K> = {
  <S, V2>(
    run: [K] extends [never] ? Acting<V, undefined, V2> : never,
  ): Call<S, undefined, V2, Provider<{ failure: CallFault<undefined>; needs: Needed<N, V, K> }>>
  <S, V2, const D, const R, I = undefined, const U extends "ignore" = never>(
    run: Acting<V, I, V2>,
    spec: Mapped<S, V2, D> & Spec<Omit<Moment<S, NoInfer<I>, V2, K, U>, "done">, R> & Asks<I, U>,
  ): Call<S, I, V2, R & Provider<{ failure: Missed<I, U>; needs: Needed<N, V, K> }>>
  <S, V2, const R, I = undefined, const U extends "ignore" = never>(
    run: Acting<V, I, V2>,
    spec: Spec<Moment<S, NoInfer<I>, NoInfer<V2>, K, U>, R> & Asks<I, U>,
  ): Call<S, I, V2, R & Provider<{ failure: Missed<I, U>; needs: Needed<N, V, K> }>>
}

type Scope = { readonly [activation]: Run }
/** Give work what it borrows apart from its scope, so a resource can have any name. */
function pass(work: unknown) {
  if (typeof work !== "function") invalid("Borrowed work needs a function")
  return (input: unknown, scope: Scope) =>
    work(scope[activation].held!.value, Object.assign(scope, { input }))
}

/**
 * Name something that the owner of the actor lends under `resources`. Declare several under one name with
 * `{ key: f.data<Key>, value: f.data<Value> }`, and let each piece of work say which with `at`.
 */
export function resource<const N extends string, V>(name: N, type: DataType<V>): Resource<N, V>
export function resource<const N extends string, V, K>(
  name: N,
  type: { readonly key: DataType<K>; readonly value: DataType<V> },
): Resource<N, V, K>
export function resource(name: string): unknown {
  const need = ({ at, onLoss = "fail", unavailable }: Partial<Need> = {}): Need => ({
    name,
    at,
    onLoss,
    unavailable,
    lend,
  })
  return Object.freeze({
    name,
    watch: () => (work: unknown, spec: Partial<Need>) =>
      stream(spec, undefined, { runner: pass(work), needs: need(spec) }),
    run: (work: unknown, spec: Partial<Need>) =>
      request(spec, {
        bind: bindFault,
        needs: need(spec),
        service: { [implementation]: pass(work) },
      }),
    call: (work: unknown, spec?: Partial<Need>) => declare(pass(work), spec, need(spec)),
  })
}

type NeedIn<C> = C extends { readonly spec: Provider<{ readonly needs: infer N }> } ? N : never
type NameOf<N> = N extends Needed<infer Name extends string> ? Name : never
/** The name of everything that the work of a table borrows. */
export type Loans<T> = [Kinds<T> & ("task" | "watch" | "call")] extends [never]
  ? never
  : NameOf<NeedIn<CellValues<T>>>
type SupplyOf<N> =
  N extends Needed<string, infer V, infer K> ? Supply<V, [K] extends [never] ? void : K> : never
// Two resources under one name need a supply that serves both.
type Both<U> = (U extends unknown ? (supply: U) => void : never) extends (supply: infer All) => void
  ? All
  : never
export type LoanOptions<T, Name extends string = Loans<T>> = [Name] extends [never]
  ? { readonly resources?: { readonly [name: string]: never } }
  : {
      readonly resources: {
        readonly [N in Name]: SupplyOf<Extract<NeedIn<CellValues<T>>, { readonly name: N }>> &
          Both<SupplyOf<Extract<NeedIn<CellValues<T>>, { readonly name: N }>>>
      }
    }

/** The calls that a step to one of the states starts, with their inputs. */
type StartsOf<B, F> = B extends {
  readonly to: infer K extends string | null
  readonly map: (...args: never[]) => infer D
}
  ? D extends { readonly calls: infer C; readonly outputs: readonly never[] }
    ? { readonly at: K extends null ? F : K; readonly calls: C }
    : never
  : never
type StartFault<T, X> = X extends { readonly at: infer K extends keyof T; readonly calls: infer C }
  ? {
      [N in keyof C & string]: N extends keyof T[K]
        ? T[K][N] extends Call<never, infer I, unknown>
          ? Fits<N, C[N], unknown extends I ? undefined : I> extends true
            ? never
            : `'${N}' in '${K & string}' takes another input. Start it with { ${N}: input }`
          : `'${N}' in '${K & string}' is not a call. A step can only start a call`
        : `'${K & string}' has no call named '${N}'`
    }[keyof C & string]
  : never
type RowFault<T, F extends keyof T> = StartFault<
  T,
  StartsOf<Branches<T[F][keyof T[F] & string], true>, F>
>
type StartFaults<T> = { [F in keyof T]: RowFault<T, F> }[keyof T]
/** Reject a step that starts a call its destination does not have. */
export type CheckStarts<T> = [StartsOf<Branches<CellValues<T>, true>, never>] extends [never]
  ? unknown
  : [StartFaults<T>] extends [never]
    ? unknown
    : {
        readonly [F in keyof T as [RowFault<T, F>] extends [never] ? never : F]: Say<RowFault<T, F>>
      }
