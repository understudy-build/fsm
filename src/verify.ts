import { structuralKey } from "./key.js"
import {
  snapshot,
  toEvent,
  trail,
  type Path,
  type Bare,
  type Edge,
  type Event,
  type Input,
  type Model,
  type Snapshot,
  type Transition,
} from "./model.js"
import { type StateKey, identity, boot } from "./traversal.js"

type Rules<A> = Readonly<Record<string, (value: A) => boolean>>
type Samples<S, E extends Event> = readonly Input<E>[] | ((state: S) => readonly Input<E>[])

export type Options<S extends Snapshot, E extends Event, O = never, R = never> = {
  /** The furthest state to expand. Its outgoing transitions are checked too. */
  readonly depth?: number
  readonly maxStates?: number
  readonly maxSteps?: number
  /** Distinguish variants within each state name. Equal keys must have equivalent futures. */
  readonly key?: StateKey<S>
  readonly invariants?: Rules<S>
  readonly transitions?: Rules<Transition<S, E, O, R>>
  /** Does every sampled state have some path to a goal? Only checked after complete exploration. */
  readonly goal?: (state: S) => boolean
} & ([E["type"]] extends [Bare<E>]
  ? { readonly events?: Samples<S, E> }
  : { readonly events: Samples<S, E> })

type Limit<S, E extends Event> =
  | { readonly reason: "depth" | "maxStates" | "maxSteps" }
  | (S & {
      readonly reason: "events"
      readonly trace: readonly E[]
      readonly missing: readonly E["type"][]
    })

export type Covered<S extends Snapshot, E extends Event> = Edge<S, E> & {
  /** A shortest sampled route through this edge. Materialized on demand. */
  readonly trace: readonly E[]
}

export type Report<S extends Snapshot, E extends Event> = {
  readonly states: number
  readonly steps: number
  readonly covered: readonly Covered<S, E>[]
  readonly uncovered: readonly Edge<S, E>[]
} & (
  | { readonly status: "checked" }
  | ({ readonly status: "limited" } & Limit<S, E>)
  | (S & { readonly status: "stranded"; readonly trace: readonly E[] })
  | (S & { readonly status: "crashed"; readonly trace: readonly E[]; readonly cause: unknown })
  | (S & {
      readonly status: "broken"
      readonly kind: "state" | "transition"
      readonly invariant: string
      readonly trace: readonly E[]
    })
)

function edgeKey({ from, event, to, kind }: Edge<Snapshot, Event>): string {
  return JSON.stringify([from, event, to, kind])
}

function violation<A>(rules?: Rules<A>) {
  const entries = Object.entries(rules ?? {})
  return (value: A) => entries.find(([, test]) => !test(value))?.[0]
}

type Visit<S, E> = {
  readonly state: S
  readonly depth: number
  readonly via?: { readonly from: Visit<S, E>; readonly event: E }
}

function path<S, E>(visit: Visit<S, E>): E[] {
  const events: E[] = []
  while (visit.via) {
    events.push(visit.via.event)
    visit = visit.via.from
  }
  return events.reverse()
}

/** Breadth-first search of the sampled event space. Returns a shortest counterexample on failure. */
export function verify<S extends Snapshot, E extends Event, O, R>(
  model: Model<S, E, O, R>,
  ...[options]: [E["type"]] extends [Bare<E>]
    ? [options?: NoInfer<Options<S, E, O, R>>]
    : [options: NoInfer<Options<S, E, O, R>>]
): Report<S, E> {
  const { depth = 32, maxStates = 10_000, maxSteps = 100_000, key } = options ?? {}
  const identify = (state: S) => structuralKey(identity(state, key))
  for (const [name, n] of Object.entries({ depth, maxStates, maxSteps })) {
    if (!Number.isSafeInteger(n) || n < (name === "maxStates" ? 1 : 0)) {
      throw new RangeError(`Invalid ${name} bound: ${n}`)
    }
  }
  const stateRule = violation<S>(options?.invariants)
  const transitionRule = violation<Transition<S, E, O, R>>(options?.transitions)
  const expected = new Map<string, Set<E["type"]>>()
  for (const { from, event, automatic } of model.edges) {
    if (automatic) continue
    if (!expected.has(from)) expected.set(from, new Set())
    expected.get(from)?.add(event)
  }
  // Omitting samples is allowed only if every event accepts a bare name.
  const samples =
    options?.events ??
    (Array.from(
      new Set(model.edges.filter((edge) => !edge.automatic).map((edge) => edge.event)),
    ) as Bare<E>[])
  const initialVisit: Visit<S, E> = { state: model.initial, depth: 0 }
  const seen = new Map([[identify(model.initial), initialVisit]])
  const parents = new Map<Visit<S, E>, Set<Visit<S, E>>>()
  const taken = new Map<string, { visit: Visit<S, E>; event?: E }>()
  for (const edge of boot(model)) taken.set(edgeKey(edge), { visit: initialVisit })
  let steps = 0
  let limit: Limit<S, E> | undefined
  function counts() {
    const covered: Covered<S, E>[] = []
    const uncovered: Edge<S, E>[] = []
    for (const edge of model.edges) {
      const first = taken.get(edgeKey(edge))
      if (first)
        covered.push({
          ...edge,
          get trace() {
            return first.event ? [...path(first.visit), first.event] : []
          },
        })
      else uncovered.push(edge)
    }
    return { states: seen.size, steps, covered, uncovered }
  }

  const initial = stateRule(model.initial)
  if (initial !== undefined)
    return {
      ...counts(),
      status: "broken",
      kind: "state",
      invariant: initial,
      ...model.initial,
      trace: [],
    }

  // Map iteration includes visits appended as each breadth-first layer expands.
  for (const visit of seen.values()) {
    const prev = visit.state
    const events = typeof samples === "function" ? samples(prev) : samples
    const missing = new Set(expected.get(prev.state))
    for (const input of events) {
      if (steps === maxSteps) return { ...counts(), status: "limited", reason: "maxSteps" }
      const event = toEvent<E>(input)
      missing.delete(event.type)
      steps++
      let step
      try {
        step = model.attempt(prev, event)
      } catch (cause) {
        return { ...counts(), status: "crashed", ...prev, trace: [...path(visit), event], cause }
      }
      const state = step.status === "accepted" ? snapshot<S>(step) : prev
      if (step.status === "accepted") {
        const chain = (step as Path)[trail]
        const first = {
          from: prev.state,
          event: event.type,
          to: chain?.path[0]?.from ?? state.state,
          kind: chain?.kind ?? step.kind,
        }
        for (const edge of [first, ...(chain?.path ?? [])]) {
          const id = edgeKey(edge)
          if (!taken.has(id)) taken.set(id, { visit, event })
        }
      }
      // Check every attempted edge before deduplication, including refusals and back-edges.
      const failed = transitionRule({ prev, event, step })
      if (failed !== undefined)
        return {
          ...counts(),
          status: "broken",
          kind: "transition",
          invariant: failed,
          ...state,
          trace: [...path(visit), event],
        }
      if (step.status !== "accepted") continue

      const id = identify(state)
      const known = seen.get(id)
      if (!known && (visit.depth === depth || seen.size === maxStates)) {
        limit ??= { reason: visit.depth === depth ? "depth" : "maxStates" }
        continue
      }
      const target = known ?? { state, depth: visit.depth + 1, via: { from: visit, event } }
      if (options?.goal) {
        const previous = parents.get(target) ?? new Set()
        previous.add(visit)
        parents.set(target, previous)
      }
      if (known) continue
      seen.set(id, target)
      const invariant = stateRule(state)
      if (invariant !== undefined)
        return {
          ...counts(),
          status: "broken",
          kind: "state",
          invariant,
          ...state,
          trace: [...path(visit), event],
        }
    }
    if (missing.size > 0)
      limit ??= { ...prev, reason: "events", trace: path(visit), missing: [...missing] }
  }
  if (limit) return { ...counts(), status: "limited", ...limit }
  if (options?.goal) {
    // Follow accepted edges backwards, including returns to previously visited states.
    const safe = new Set<Visit<S, E>>()
    for (const visit of seen.values()) if (options.goal(visit.state)) safe.add(visit)
    for (const visit of safe) for (const prev of parents.get(visit) ?? []) safe.add(prev)
    for (const visit of seen.values()) {
      if (!safe.has(visit))
        return { ...counts(), status: "stranded", ...visit.state, trace: path(visit) }
    }
  }
  return { ...counts(), status: "checked" }
}

export { analyze } from "./analyze.js"
export { replay } from "./replay.js"
export { mermaid } from "./mermaid.js"
export { interleave, type Interleavings } from "./interleave.js"
export { virtualClock, type VirtualClock } from "./virtualClock.js"
export { simulate, type Simulation } from "./simulate.js"
export { explore } from "./explore.js"
export { reproduce, type Reproduction } from "./reproduce.js"
