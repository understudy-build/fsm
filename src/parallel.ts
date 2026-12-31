import { reply, type Context, type Local, type ParallelPlan } from "./activity.js"
import type { ReasonsFor, Shape } from "./author.js"
import type { Flow } from "./automatic.js"
import type { Members } from "./children.js"
import { decision, deliver, shape, type Quiet } from "./edge.js"
import type { Emission } from "./emit.js"
import { expand, type Result } from "./graph.js"
import type { Machine } from "./machine.js"
import {
  invalid,
  message,
  snapshot,
  startup,
  type Entry,
  type EventAt,
  type Input,
  type All,
  type Fits,
  type Holds,
  type IsNever,
  type Named,
  type Problem,
  type Snapshot,
  type StateOf,
  type Vetoed,
} from "./model.js"
import { decided, landed } from "./nodes.js"
import type { StateRow } from "./on.js"
import type { Refusal } from "./refuse.js"
import type { Member, Decide, Move, Decided, Accepted, Data, Site } from "./region.js"
import { regions as mount } from "./regions.js"
import { origins } from "./schedule.js"
import type { Issue } from "./schema.js"
import type { Route } from "./to.js"
import type { RuntimeModel } from "./transition.js"

/** What a decision of the regions can report, whichever of them made it. */
export type Decision<Site, O, R> =
  | Emission<void, O>
  | (IsNever<Site, R> extends true ? never : Refusal<R>)
/** The regions of a state, each with the handle, the view and the services of a child. */
export interface Parallel<P = Members, D = unknown> {
  readonly kind: "parallel"
  readonly [expand]: (context: never) => void
  readonly members: P
  readonly map: (data: never) => D
}
/** A region decides its own tasks and timers. Its replies carry its name, and stay private. */
export type RegionReplies<P> = {
  [N in keyof P & string]: P[N] extends readonly [
    Machine<infer _S, infer E, infer _O, infer _R, infer _T, infer _I, infer X>,
    unknown,
  ]
    ? Prefixed<N, Extract<E, { type: X }>>
    : never
}[keyof P & string]
type Prefixed<N extends string, E> = E extends { readonly type: infer K extends string }
  ? EventAt<`${N}.${K}`, E["data" & keyof E]>
  : never

const ignored = Object.freeze({ status: "ignored" } as const)

// Ask every region before any of them moves. The first refusal answers for all, and a
// throwing mapper leaves with the previous data still in place.
function decide(members: readonly Member[], type: string): Decide {
  return (data, payload) => {
    const event = message(type, payload)
    const moves = new Map<string, Move>()
    const outputs: unknown[] = []
    let send: Decided["send"]
    for (const { name, model } of members) {
      const step = model.attempt(data[name]!, event) as Result
      if (step.status === "refused") return step
      if (step.status !== "accepted") continue
      const state = snapshot(step)
      const from = data[name]!
      const before = origins.get(from)
      if (before) before.from = undefined
      origins.set(state, { from, step })
      moves.set(name, { step, state, event })
      outputs.push(...step.outputs)
      send ??= (step as Accepted)[deliver]
    }
    return moves.size ? { status: "accepted", moves, outputs, send } : ignored
  }
}

// One route per event keeps the regions inside the ordinary transition: a stay on their state.
function route(choose: Decide) {
  return {
    to: null,
    map: (data: unknown, payload: unknown) => ({
      [decision](enter: (data: Data, outputs: readonly unknown[]) => Accepted) {
        const result = choose(data as Data, payload)
        if (result.status !== "accepted") return result
        const next: Record<string, Snapshot> = { ...(data as Data) }
        for (const [name, { state }] of result.moves) next[name] = state
        const step = enter(next, result.outputs)
        decided.set(step, result.moves)
        landed.set(result.moves, next)
        return result.send ? Object.defineProperty(step, deliver, { value: result.send }) : step
      },
    }),
  }
}

function begin({ name, model }: Member, seed: Input<Snapshot> | undefined): Snapshot {
  const entry = model[startup](seed) as Entry<Snapshot> & { outputs?: readonly unknown[] }
  // The step that enters the regions was already decided, so nothing could deliver these.
  if (entry.outputs?.length) invalid(`Region "${name}" cannot emit from an automatic rule on entry`)
  const state = snapshot(entry)
  origins.set(state, { from: seed, step: entry })
  return state
}

// Persistence brings the check of one machine, so its bundle holds nothing about regions.
function storage(members: readonly Member[]): NonNullable<Shape["regions"]> {
  return (compile) => {
    const parts = members.map(({ name, model }) => ({ name, ...compile(name, model) }))
    function validate(input: unknown) {
      const rest: Record<string, unknown> = { __proto__: null, ...(input as object) }
      const value: Record<string, unknown> = Object.create(null)
      for (const { name, schema } of parts) {
        const result = schema["~standard"].validate(rest[name]) as {
          value: unknown
          issues?: Issue[]
        }
        if (result.issues)
          return {
            issues: result.issues.map((issue) => ({
              ...issue,
              path: [name, ...(issue.path ?? [])],
            })),
          }
        value[name] = result.value
        delete rest[name]
      }
      for (const name of Object.keys(rest))
        return { issues: [{ path: [name], message: "Unknown region" }] }
      return { value }
    }
    return {
      schema: { "~standard": { version: 1, validate } },
      encode: (data: Data) =>
        Object.fromEntries(parts.map(({ name, encode }) => [name, encode(data[name]!)])),
    }
  }
}

const sites = new WeakMap<Flow, Map<string, Site>>()
function install(flow: Flow): Map<string, Site> {
  const known = sites.get(flow)
  if (known) return known
  const found = new Map<string, Site>()
  sites.set(flow, found)
  // Other declarations of the machine install their own hooks, before or after this one.
  flow.wrap = () => {
    const { mount: inner, start, finish = flow.record } = flow
    flow.mount = mount(found, inner)
    // History and automatic rules can replace an accepted step. Keep the
    // original region moves even when the parent immediately leaves this state.
    flow.finish = (from, step) => {
      const next = finish?.(from, step) ?? step
      const moves = next !== step && decided.get(step)
      if (moves) decided.set(next, moves)
      return next
    }
    flow.start = (state) => {
      const site = found.get(state.state)
      const filled = site ? { ...state, data: site.fill(state.data) } : state
      return start?.(filled) ?? filled
    }
  }
  return found
}

type Is<M> =
  M extends Machine<infer S, infer E, infer O, infer R, infer T, infer I, infer P>
    ? {
        state: S
        event: Exclude<E, { type: P }>
        output: O
        reason: R
        rows: T
        start: I
        private: P
      }
    : never
type EventsOf<M> = Is<M>["event"]
type PublicNames<P> = { [N in keyof P]: EventsOf<P[N]>["type"] }[keyof P] & string
type Handles<M, J> = J extends EventsOf<M>["type"] ? true : false
type Handlers<P, J> = { [N in keyof P]: Handles<P[N], J> extends true ? N : never }[keyof P]
/** The data that an event needs in one region, or never when it carries none. */
type DataAt<
  M,
  J extends string,
  D = Named<EventsOf<M>, J>["data"],
  H = Holds<J, D>,
> = H extends "some" ? D : H extends "maybe" ? Exclude<D, void> : never
// A region that reads no data shares an event with one that does. The event then carries that data,
// which is optional only when no region needs it.
type Payload<P, J extends string, D = EachData<P, J>> =
  IsNever<J, D> extends true ? void : D | ([Needs<P, J>] extends [never] ? undefined : never)
type EachData<P, J extends string> = { [N in keyof P]: DataAt<P[N], J> }[Handlers<P, J>]
type Needs<P, J extends string> = {
  [N in keyof P]: Holds<J, Named<EventsOf<P[N]>, J>["data"]> extends "some" ? N : never
}[Handlers<P, J>]
type RegionReasons<T, J> = {
  [K in keyof T & string]: J extends keyof T[K] ? ReasonsFor<T, K, T[K][J]> : never
}[keyof T & string]
type ReasonsAt<P, J> = {
  [N in Handlers<P, J>]: RegionReasons<Is<P[N]>["rows"], J>
}[Handlers<P, J>]
/** Each event of the regions is a stay on their state, and is ignored when none can handle it. */
export type RegionEvents<P> = {
  readonly [J in PublicNames<P>]: Quiet &
    Route<
      unknown,
      Payload<P, J>,
      null,
      Decision<J, Is<P[Handlers<P, J>]>["output"], ReasonsAt<P, J>>
    >
}

/** The data of a state with regions: the snapshot of each region, by its name. */
export type RegionData<P> = { readonly [N in keyof P]: StateOf<P[N]> }
/** Where the regions start. A region left out starts in the initial state of its machine. */
export type RegionSeeds<P> = { readonly [N in keyof P]?: Input<StateOf<P[N]>> | undefined }

// A send from one region reaches the others, so it takes their data and can meet their refusal.
type Tagged<E, P, N extends keyof P> = E extends { readonly type: infer J extends string }
  ? J extends PublicNames<Omit<P, N>>
    ? EventAt<J, Payload<P, J>> &
        (IsNever<J, ReasonsAt<Omit<P, N>, J>> extends true
          ? unknown
          : Vetoed<ReasonsAt<Omit<P, N>, J>>)
    : E
  : never
type Veto<P, N extends keyof P> = {
  [J in EventsOf<P[N]>["type"]]: ReasonsAt<Omit<P, N>, J>
}[EventsOf<P[N]>["type"]]
type RegionModel<P, N extends keyof P> = [
  EventsOf<P[N]>["type"] & PublicNames<Omit<P, N>>,
] extends [never]
  ? P[N]
  : P[N] extends Machine<infer S, infer E, infer O, infer R, infer T, infer I, infer X, infer G>
    ? Machine<S, Tagged<E, P, N>, O, R | Veto<P, N>, T, I, X, G>
    : never
export type RegionCell<P> = {
  readonly "(regions)": Parallel<
    { readonly [N in keyof P & string]: readonly [RegionModel<P, N>, never] },
    Decision<P, Is<P[keyof P]>["output"], Is<P[keyof P]>["reason"]>
  >
}
export type ParallelRow<P> = RegionEvents<P> &
  RegionCell<P> &
  StateRow<RegionData<P>, void | RegionSeeds<P>>
type Taken<R, P> = {
  readonly [
    J in keyof R & PublicNames<P>
  ]: Problem<`Region '${Handlers<P, J> & string}' already handles '${J}'`>
}
// While TypeScript infers the cells of a row, R is still any row, which would hold every event.
type CheckRow<R, P> = string extends keyof R
  ? [Local<RegionData<P>>] extends [R]
    ? unknown
    : Taken<R, P>
  : Taken<R, P>
// An interface keeps its name in emitted declarations, where its parts could not be named.
export interface WithRow<P> {
  <const R extends Local<RegionData<P>>>(row: R & NoInfer<CheckRow<R, P>>): R & ParallelRow<P>
}
/** A state that runs regions. Use it alone, or call it with its own events and work. */
export type ParallelState<P> = ParallelRow<P> & WithRow<P>

type Kids<T> = {
  [F in keyof T]: {
    [K in keyof T[F] & string]: T[F][K] extends { readonly kind: "child" | "join" } ? K : never
  }[keyof T[F] & string]
}[keyof T]
type Agree<Site, A, B> =
  IsNever<Site, A> extends true
    ? true
    : IsNever<Site, B> extends true
      ? true
      : All<Fits<Site, A, B> | Fits<Site, B, A>>
type StatesWith<M, J> = {
  [F in keyof Is<M>["rows"] & string]: J extends keyof Is<M>["rows"][F] ? F : never
}[keyof Is<M>["rows"] & string]
type Clash<P, N extends keyof P, J extends string> = {
  [Other in Exclude<Handlers<P, J>, N> & string]: Agree<
    J,
    DataAt<P[N], J>,
    DataAt<P[Other], J>
  > extends true
    ? never
    : `'${J}' in '${N & string}.${StatesWith<P[N], J>}' and in '${Other}.${StatesWith<P[Other], J>}' must carry the same data`
}[Exclude<Handlers<P, J>, N> & string]
type Clashes<P, N extends keyof P> = {
  [J in EventsOf<P[N]>["type"]]: Clash<P, N, J>
}[EventsOf<P[N]>["type"]]
type CheckRegion<P, N extends keyof P> = [Is<P[N]>] extends [never]
  ? Problem<`Region '${N & string}' must be a machine`>
  : [Kids<Is<P[N]>["rows"]>] extends [never]
    ? IsNever<N, Clashes<P, N>> extends true
      ? unknown
      : Problem<Clashes<P, N>>
    : Problem<`Region '${N & string}' owns the child '${Kids<Is<P[N]>["rows"]> & string}'. Declare it on the state that runs the regions`>
// Tests for {} alone. While P is still unknown it is object, and an error then would fix it there.
type Filled<P> = P extends Record<string, never> ? Problem<"Name at least one region"> : unknown
type Check<P> = { readonly [N in keyof P]: CheckRegion<P, N> }

/**
 * Run several machines as the regions of one state. An event reaches every region that handles it,
 * and all of them move in one commit.
 */
export function parallel<const P extends object>(
  regions: P & NoInfer<Check<P>> & NoInfer<Filled<P>>,
): ParallelState<P>
export function parallel(regions: Record<string, RuntimeModel>): unknown {
  const members: Member[] = Object.entries(regions).map(([name, model]) => ({ name, model }))
  if (!members.length) invalid("Expected named regions")
  const listeners: Record<string, Member[]> = Object.create(null)
  const outcomes: Site["events"] = Object.create(null)
  for (const member of members) {
    const { name, model } = member
    if (model.plans.some((plan) => plan.kind === "child"))
      invalid(`Declare the children of region "${name}" on the state that runs the regions`)
    // Register a member once per public event. A private reply in one region
    // can have the same spelling as a public event in another.
    const internal = new Set<string>(model.internal)
    const seen = new Set<string>()
    for (const { event, automatic } of model.edges) {
      if (automatic || seen.has(event)) continue
      seen.add(event)
      if (internal.has(event)) outcomes[name + "." + event] = decide([member], event)
      else (listeners[event] ??= []).push(member)
    }
  }
  const events: Site["events"] = Object.create(null)
  const site: Site = {
    members,
    events,
    fill(seeds, previous) {
      if (previous && (seeds === undefined || seeds === previous)) return previous
      const given = (seeds ?? {}) as Record<string, Input<Snapshot> | undefined>
      return Object.fromEntries(
        members.map((member) => {
          const { name } = member
          const seed = Object.hasOwn(given, name) ? given[name] : undefined
          const kept = previous?.[name]
          return [name, kept && (seed === undefined || seed === kept) ? kept : begin(member, seed)]
        }),
      )
    },
  }
  const row: Record<PropertyKey, unknown> = {
    __proto__: null,
    "(regions)": {
      kind: "parallel",
      [expand](context: Context) {
        const { flow, jobs, state } = context
        install(flow).set(state, site)
        const children = (flow.children ??= new Map())
        const from = new Set([state])
        for (const { name } of members) {
          if (children.has(name)) invalid("Conflicting child " + name)
          children.set(name, from)
        }
        for (const [event, choose] of Object.entries(outcomes))
          reply(context, { event, choice: route(choose) as never })
        jobs.push(Object.freeze<ParallelPlan>({ kind: "parallel", from, members }))
      },
    },
    [shape]: {
      parse(step, source) {
        // A region move already contains parsed snapshots. Only new seeds need filling.
        if (!decided.get(step))
          step.data = site.fill(step.data, step.kind === "stay" ? (source.data as Data) : undefined)
        return step
      },
      regions: storage(members),
    } satisfies Shape,
  }
  for (const [event, owners] of Object.entries(listeners)) {
    const choose = decide(owners, event)
    events[event] = choose
    row[event] = route(choose)
  }
  // An event can share its name with a property of every function, such as "name".
  const own = (local: object) => {
    for (const name of Object.keys(local))
      if (name in events) invalid(`A region already handles "${name}"`)
    return { ...local, ...row }
  }
  return Object.defineProperties(own, Object.getOwnPropertyDescriptors(row))
}
