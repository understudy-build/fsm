import { tagged, trail, startup, type Entry, type Path } from "./model.js"
import type { Bare, Edge, Input, Model, Tagged, Transition } from "./model.js"
export { virtualClock, type VirtualClock } from "./clock.js"

function boot(model: { [startup]?: () => Entry<Tagged> }) {
  return model[startup]?.()[trail]?.path ?? []
}

/** Structural paths ignore guards and require no samples or running actor. */
export function analyze<S extends Tagged, E extends Tagged, O extends Tagged, R>(
  model: Model<S, E, O, R>,
) {
  const outgoing = new Map<string, Edge<S, E>[]>()
  for (const edge of model.edges) {
    const row = outgoing.get(edge.from) ?? []
    row.push(edge)
    outgoing.set(edge.from, row)
  }
  const incoming = new Map<string, Edge<S, E>>()
  const reached = new Set([boot(model)[0]?.from ?? model.initial._tag])
  for (const from of reached) {
    for (const edge of outgoing.get(from) ?? []) {
      if (reached.has(edge.to)) continue
      reached.add(edge.to)
      incoming.set(edge.to, edge)
    }
  }
  return {
    unreachable: model.states.filter((tag) => !reached.has(tag)),
    terminal: model.states.filter((tag) => !outgoing.has(tag)),
    pathTo(tag: S["_tag"]) {
      if (!reached.has(tag)) return undefined
      const path: Edge<S, E>[] = []
      for (let edge = incoming.get(tag); edge; edge = incoming.get(edge.from)) path.push(edge)
      return path.reverse()
    },
  }
}

type StateKey<S> = (state: S) => string | number | boolean | bigint
function identity<S extends Tagged>(state: S, key?: StateKey<S>) {
  return key ? { _tag: state._tag, key: key(state) } : state
}

type Rules<A> = Readonly<Record<string, (value: A) => boolean>>
type Samples<S, E extends Tagged> = readonly Input<E>[] | ((state: S) => readonly Input<E>[])

export type Options<S extends Tagged, E extends Tagged, O extends Tagged = never, R = never> = {
  /** The furthest state to expand. Its outgoing transitions are checked too. */
  readonly depth?: number
  readonly maxStates?: number
  readonly maxSteps?: number
  /** Distinguish variants within each state tag. Equal keys must have equivalent futures. */
  readonly key?: StateKey<S>
  readonly invariants?: Rules<S>
  readonly transitions?: Rules<Transition<S, E, O, R>>
  /** Does every sampled state have some path to a goal? Only checked after complete exploration. */
  readonly goal?: (state: S) => boolean
} & ([E["_tag"]] extends [Bare<E>]
  ? { readonly events?: Samples<S, E> }
  : { readonly events: Samples<S, E> })

type Limit<S, E extends Tagged> =
  | { readonly reason: "depth" | "maxStates" | "maxSteps" }
  | {
      readonly reason: "events"
      readonly state: S
      readonly trace: readonly E[]
      readonly missing: readonly E["_tag"][]
    }

export type Covered<S extends Tagged, E extends Tagged> = Edge<S, E> & {
  /** A shortest sampled route through this edge. Materialized on demand. */
  readonly trace: readonly E[]
}

export type Report<S extends Tagged, E extends Tagged> = {
  readonly states: number
  readonly steps: number
  readonly covered: readonly Covered<S, E>[]
  readonly uncovered: readonly Edge<S, E>[]
} & (
  | { readonly _tag: "checked" }
  | ({ readonly _tag: "limited" } & Limit<S, E>)
  | { readonly _tag: "stranded"; readonly state: S; readonly trace: readonly E[] }
  | {
      readonly _tag: "crashed"
      readonly state: S
      readonly trace: readonly E[]
      readonly cause: unknown
    }
  | {
      readonly _tag: "broken"
      readonly kind: "state" | "transition"
      readonly invariant: string
      readonly state: S
      readonly trace: readonly E[]
    }
)

// Build a graph of data-only arrays. Assign reference numbers in traversal order
// *after* sorting collections, so an alias cannot encode their insertion order.
function serialize(root: unknown, anchors?: ReadonlyMap<object, number>): string {
  const refs = new Map<object, number>()
  return JSON.stringify(root, (_, value: unknown) => {
    if (!Array.isArray(value)) return value
    const anchor = anchors?.get(value)
    if (anchor !== undefined) return ["anchor", anchor]
    const seen = refs.get(value)
    if (seen !== undefined) return ["ref", seen]
    refs.set(value, refs.size)
    return value
  })
}

function ordered(items: unknown[], anchors: ReadonlyMap<object, number>) {
  return items
    .map((item) => ({ item, key: serialize(item, anchors) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ item }) => item)
}

// Never evaluate a state getter or call a user-defined toJSON.
function structuralKey(state: unknown): string {
  const nodes = new Map<object, unknown[]>()
  const collections: { node: unknown[]; items: unknown[] }[] = []
  function unsupported(): never {
    throw new TypeError("Unsupported state value. Supply a key function.")
  }
  function encode(value: unknown, depth: number): unknown {
    if (depth > 512) return unsupported()
    switch (typeof value) {
      case "string":
      case "boolean":
        return value
      case "undefined":
        return ["undefined"]
      case "number":
        return ["number", Object.is(value, -0) ? "-0" : String(value)]
      case "bigint":
        return ["bigint", String(value)]
      case "object":
        break
      default:
        return unsupported()
    }
    if (value === null) return null
    const seen = nodes.get(value)
    if (seen) return seen
    const node: unknown[] = []
    nodes.set(value, node)
    const prototype = Object.getPrototypeOf(value)
    if (Object.getOwnPropertySymbols(value).length) return unsupported()
    const own = Object.getOwnPropertyNames(value)
    const child = (item: unknown) => encode(item, depth + 1)
    if (!own.length && prototype === Date.prototype && value instanceof Date)
      node.push("date", String(value.getTime()))
    else if (!own.length && prototype === Map.prototype && value instanceof Map) {
      node.push("map")
      collections.push({ node, items: Array.from(value, ([k, v]) => [child(k), child(v)]) })
    } else if (!own.length && prototype === Set.prototype && value instanceof Set) {
      node.push("set")
      collections.push({ node, items: Array.from(value, child) })
    } else if (prototype === RegExp.prototype && value instanceof RegExp && own.length === 1)
      node.push("regexp", value.source, value.flags)
    else {
      const error = value instanceof Error
      const kind = error
        ? "error"
        : prototype === Object.prototype
          ? "object"
          : prototype === null
            ? "dictionary"
            : prototype === Array.prototype && Array.isArray(value)
              ? "array"
              : unsupported()
      // Error.stack is host-specific and may be lazy. The name and message
      // can be inherited, while cause is usually non-enumerable.
      const fields = error ? [...new Set(["name", "message", "cause", ...Object.keys(value)])] : own
      node.push(
        kind,
        fields.sort().map((key) => {
          let owner: object | null = value
          while (owner && !Object.hasOwn(owner, key)) owner = Object.getPrototypeOf(owner)
          const field = owner && Object.getOwnPropertyDescriptor(owner, key)
          if (field && !("value" in field)) return unsupported()
          return [key, child(field?.value)]
        }),
      )
    }
    return node
  }
  const root = encode(state, 0)
  if (collections.length) {
    // Number references reachable through ordered fields first. A selected item
    // can then be distinguished from an equal-looking sibling in an unordered set.
    const anchors = new Map<object, number>()
    function index(value: unknown) {
      if (!Array.isArray(value) || anchors.has(value)) return
      anchors.set(value, anchors.size)
      for (const child of value) index(child)
    }
    index(root)
    // Children were collected before their enclosing map or set.
    for (const { node, items } of collections) node.push(ordered(items, anchors))
  }
  return serialize(root)
}

function edgeKey({ from, event, to, kind }: Edge<Tagged, Tagged>): string {
  return JSON.stringify([from, event, to, kind])
}

function violation<A>(rules?: Rules<A>) {
  const entries = Object.entries(rules ?? {})
  return (value: A) => entries.find(([, test]) => !test(value))?.[0]
}

/** Apply events from the initial state without starting activities or delivering outputs. */
export function replay<S extends Tagged, E extends Tagged, O extends Tagged, R>(
  model: Model<S, E, O, R>,
  events: readonly NoInfer<Input<E>>[],
): readonly Transition<S, E, O, R>[] {
  let prev = model.initial
  return events.map((input) => {
    const event = tagged<E>(input)
    const step = model.attempt(prev, event)
    const record = { prev, event, step }
    if (step._tag === "accepted") prev = step.state
    return record
  })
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
export function verify<S extends Tagged, E extends Tagged, O extends Tagged, R>(
  model: Model<S, E, O, R>,
  ...[options]: [E["_tag"]] extends [Bare<E>]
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
  const expected = new Map<string, Set<E["_tag"]>>()
  for (const { from, event, automatic } of model.edges) {
    if (automatic) continue
    if (!expected.has(from)) expected.set(from, new Set())
    expected.get(from)?.add(event)
  }
  // Omitting samples is allowed only if every event accepts a bare tag.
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
      _tag: "broken",
      kind: "state",
      invariant: initial,
      state: model.initial,
      trace: [],
    }

  // Map iteration includes visits appended as each breadth-first layer expands.
  for (const visit of seen.values()) {
    const prev = visit.state
    const events = typeof samples === "function" ? samples(prev) : samples
    const missing = new Set(expected.get(prev._tag))
    for (const input of events) {
      if (steps === maxSteps) return { ...counts(), _tag: "limited", reason: "maxSteps" }
      const event = tagged<E>(input)
      missing.delete(event._tag)
      steps++
      let step
      try {
        step = model.attempt(prev, event)
      } catch (cause) {
        return { ...counts(), _tag: "crashed", state: prev, trace: [...path(visit), event], cause }
      }
      const state = step._tag === "accepted" ? step.state : prev
      if (step._tag === "accepted") {
        const chain = (step as Path)[trail]
        const first = {
          from: prev._tag,
          event: event._tag,
          to: chain?.path[0]?.from ?? state._tag,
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
          _tag: "broken",
          kind: "transition",
          invariant: failed,
          state,
          trace: [...path(visit), event],
        }
      if (step._tag !== "accepted") continue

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
          _tag: "broken",
          kind: "state",
          invariant,
          state,
          trace: [...path(visit), event],
        }
    }
    if (missing.size > 0)
      limit ??= { reason: "events", state: prev, trace: path(visit), missing: [...missing] }
  }
  if (limit) return { ...counts(), _tag: "limited", ...limit }
  if (options?.goal) {
    // Follow accepted edges backwards, including returns to previously visited states.
    const safe = new Set<Visit<S, E>>()
    for (const visit of seen.values()) if (options.goal(visit.state)) safe.add(visit)
    for (const visit of safe) for (const prev of parents.get(visit) ?? []) safe.add(prev)
    for (const visit of seen.values()) {
      if (!safe.has(visit))
        return { ...counts(), _tag: "stranded", state: visit.state, trace: path(visit) }
    }
  }
  return { ...counts(), _tag: "checked" }
}

function label(tag: string) {
  if (tag.length === 0) return "∅"
  return tag.replace(/[^\p{L}\p{N}_ ]/gu, (char) => `#${char.codePointAt(0)};`)
}

/** Render the declared edges. Guards are not executed. */
export function mermaid<S extends Tagged, E extends Tagged, O extends Tagged, R>(
  model: Model<S, E, O, R>,
): string {
  const ids = new Map(model.states.map((tag, i) => [tag, `s${i}`]))
  return [
    "stateDiagram-v2",
    ...model.states.map((tag) => `  state "${label(tag)}" as ${ids.get(tag)}`),
    `  [*] --> ${ids.get(boot(model)[0]?.from ?? model.initial._tag)}`,
    ...model.edges.map(
      ({ from, event, to, kind }) =>
        `  ${ids.get(from)} --> ${ids.get(to)} : ${label(event)}${kind === "stay" ? " (stay)" : ""}`,
    ),
  ].join("\n")
}

// Lexicographic successor of a multiset permutation. Each run of equal indices
// represents one ordered feed, so no permutations within a feed are generated.
function advanceOrder(order: number[]) {
  let i = order.length - 2
  while (i >= 0 && order[i]! >= order[i + 1]!) i--
  if (i < 0) return false
  let j = order.length - 1
  while (order[j]! <= order[i]!) j--
  ;[order[i], order[j]] = [order[j]!, order[i]!]
  for (let l = i + 1, r = order.length - 1; l < r; l++, r--) {
    ;[order[l], order[r]] = [order[r]!, order[l]!]
  }
  return true
}

type Observation<S, O, R> = {
  readonly state: S
  readonly outputs: readonly O[]
  readonly refusals: readonly R[]
}
type Witness<S, E, O, R> = Observation<S, O, R> & { readonly trace: readonly E[] }
export type Interleavings<S, E, O, R> = { readonly schedules: number; readonly steps: number } & (
  | { readonly _tag: "same"; readonly first: Witness<S, E, O, R> }
  | {
      readonly _tag: "different"
      readonly first: Witness<S, E, O, R>
      readonly other: Witness<S, E, O, R>
    }
  | { readonly _tag: "limited"; readonly reason: "maxSchedules" | "maxSteps" }
  | { readonly _tag: "crashed"; readonly trace: readonly E[]; readonly cause: unknown }
)

/** Compare every legal merge of ordered event sources. Stop at the first differing outcome.
 * Supply observe to compare only what the caller can see. Includes fixed setup and follow-up. */
export function interleave<S extends Tagged, E extends Tagged, O extends Tagged, R>(
  model: Model<S, E, O, R>,
  options: {
    readonly before?: readonly NoInfer<Input<E>>[]
    readonly lanes: readonly (readonly NoInfer<Input<E>>[])[]
    readonly after?: readonly NoInfer<Input<E>>[]
    /** Compare states by tag and key while still comparing outputs and refusals. */
    readonly key?: StateKey<S>
    /** Replace the entire comparison, including the state key. */
    readonly observe?: (result: Observation<S, O, R>) => unknown
    readonly maxSchedules?: number
    readonly maxSteps?: number
  },
): Interleavings<S, E, O, R> {
  const {
    before = [],
    lanes,
    after = [],
    observe,
    key,
    maxSchedules = 10000,
    maxSteps = 100000,
  } = options
  for (const [name, n] of Object.entries({ maxSchedules, maxSteps })) {
    if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`Invalid ${name} bound: ${n}`)
  }
  let steps = 0,
    schedules = 0
  const length = lanes.reduce((n, lane) => n + lane.length, before.length + after.length)
  if (length > maxSteps) return { _tag: "limited", reason: "maxSteps", schedules, steps }
  const feeds = lanes.filter((lane) => lane.length)
  const order = feeds.flatMap((lane, index) => lane.map(() => index))
  function* schedule() {
    yield* before
    const next = feeds.map(() => 0)
    for (const lane of order) {
      const offset = next[lane]!
      yield feeds[lane]![offset]!
      next[lane] = offset + 1
    }
    yield* after
  }
  let first: Witness<S, E, O, R> | undefined, baseline: string | undefined
  do {
    if (schedules === maxSchedules) return { _tag: "limited", reason: "maxSchedules", schedules, steps }
    if (steps + length > maxSteps) return { _tag: "limited", reason: "maxSteps", schedules, steps }
    const trace: E[] = []
    const outputs: O[] = []
    const refusals: R[] = []
    let state = model.initial
    for (const input of schedule()) {
      const event = tagged<E>(input)
      trace.push(event)
      steps++
      try {
        const result = model.attempt(state, event)
        if (result._tag === "accepted") {
          state = result.state
          for (const effect of result.outputs) outputs.push(effect)
        } else if (result._tag === "refused") refusals.push(result.reason)
      } catch (cause) {
        return { _tag: "crashed", cause, trace, schedules, steps }
      }
    }
    schedules++
    const result = { state, outputs, refusals }
    let outcome: string
    try {
      outcome = structuralKey(
        observe ? observe(result) : { state: identity(state, key), outputs, refusals },
      )
    } catch (cause) {
      return { _tag: "crashed", cause, trace, schedules, steps }
    }
    if (!first) {
      first = { ...result, trace }
      baseline = outcome
    } else if (outcome !== baseline)
      return { _tag: "different", first, other: { ...result, trace }, schedules, steps }
  } while (advanceOrder(order))
  return { _tag: "same", first, schedules, steps }
}
export { simulate, explore, type Simulation } from "./simulate.js"
