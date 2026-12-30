import type { TimerPlan, Context, Branch, Outcome, Row } from "./activity.js"
import type { Flow } from "./automatic.js"
import { decision, shape, skip } from "./edge.js"
import { born } from "./journal.js"
import {
  bare,
  bind,
  rawBrowser,
  invalid,
  message,
  snapshot,
  toEvent,
  type Bind,
  runtime,
  startup,
  type Edge,
  type Event,
  type Snapshot,
  type Step,
} from "./model.js"

declare const process: { env: { NODE_ENV?: string } }

const freeze = Object.freeze
const ignored = freeze({ status: "ignored" } as const)
const noOutputs = freeze([])

export type Result = Step<Snapshot, unknown, unknown>
type Dispatch = (state: Snapshot, payload?: unknown) => Result

export const expand = Symbol()
export const read = Symbol()
export const compound = Symbol()
export type Definition = {
  initial: string | Snapshot
  states: Record<string, Row>
  internal?: readonly string[]
}

export function build(definition: Definition) {
  const nest = Object.values(definition.states).find(
    (row) => (row as Partial<Compound>)?.[compound],
  ) as Partial<Compound> | undefined
  const made = (nest?.[compound] ?? compile)(definition)
  return (rawBrowser ? "production" : process.env.NODE_ENV) === "production" ? made : born(made)
}

type Compound = { [compound]: (definition: Definition) => ReturnType<typeof compile> }

export type Target = {
  /** Whether a reply carries data. Public events and unbound tasks defer to the destination. */
  carries?: boolean | undefined
  to: string | null
  automatic?: true
  map?:
    | (((data: unknown, payload: unknown) => unknown) & {
        readonly [read]?: (data: unknown, payload: unknown) => unknown
      })
    | undefined
  /** Take the leaf that this group remembers, if it matches the destination. */
  resume?: string
}

export type Targets = readonly Target[] & {
  readonly pick?: (payload: unknown) => readonly Target[]
}

// Public transitions and private outcomes share the same ordered-choice checks.
export function choices(choice: Outcome, location: string) {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const list: readonly Branch<unknown, unknown>[] = Array.isArray(choice) ? choice : [choice]
  if (!production && !list.length) invalid(`No targets at ${location}`)
  return Array.from(list, (branch, index) => {
    const target: Target =
      typeof branch === "string" ? { to: branch } : { to: branch?.to, map: branch?.map }
    if (!production && typeof target?.map !== "function") {
      if (target?.to === undefined || target.map) invalid(`Missing mapper at ${location}`)
      if (index + 1 < list.length) invalid(`Early fallback at ${location}`)
    }
    return target
  })
}

export function checkRow(row: unknown, name: string) {
  // A row without events can be the function that declares its data.
  if (
    !row ||
    !(typeof row === "object" || (typeof row === "function" && shape in row)) ||
    Array.isArray(row)
  )
    invalid(`Expected an event table for "${name}"`)
}

export function compile(
  { initial: entry, states: definitions, internal = [] }: Definition,
  record?: (from: Snapshot, step: Result) => Result,
) {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const jobs: Context["jobs"] = []
  const timers: TimerPlan[] = []
  const inferred = new Set<string>()
  const flow: Flow = { record, inferred }
  const events = new Set<string>()
  const replies = new Map<string, object>()
  const edges: Edge<Snapshot, Event>[] = []
  const rows = new Map<string, { [shape]: Row[typeof shape]; routes: Map<string, Targets> }>()
  // Each transition has one ordered list. The actor, debugger, pure cursor and
  // automatic rules all read it. Keep the table independent of the source objects.
  for (const [from, row] of Object.entries(definitions)) {
    if (!production) checkRow(row, from)
    const routes = new Map<string, Targets>()
    rows.set(from, { [shape]: row[shape], routes })
    const add = (event: string, branches: Targets): Dispatch | void => {
      const targets = new Set<string | null>()
      for (const { to: dest, automatic, map, carries } of branches) {
        // A public event can also enter a state whose input is defined elsewhere.
        if (dest !== null && (map || carries)) inferred.add(dest)
        if (targets.has(dest)) continue
        targets.add(dest)
        edges.push(
          freeze({
            from,
            event,
            to: dest === null ? from : dest,
            kind: dest === null ? "stay" : "enter",
            ...(automatic && { automatic }),
          }),
        )
      }
      if (branches[0]?.automatic)
        return (state) => decide(state, { event: { type: event }, targets: branches })
      routes.set(event, branches)
    }
    for (const [name, value] of Object.entries(row)) {
      if (value?.[expand])
        value[expand]({ state: from, name, jobs, timers, replies, events, add, flow })
      else {
        if (!production) events.add(name)
        add(name, choices(value, production ? "" : from + "." + name))
      }
    }
  }
  for (const edge of edges)
    if (!rows.has(edge.to))
      invalid(production ? "FSM2" : `Unknown target "${edge.to}" at ${edge.from}.${edge.event}`)
  if (!production) {
    for (const name of replies.keys())
      if (events.has(name)) invalid(`Event "${name}" conflicts with a reply`)
    for (const name of internal) if (!events.has(name)) invalid(`Unknown internal event "${name}"`)
  }
  function rowFor(name: string) {
    return rows.get(name) ?? invalid(production ? "FSM4" : `Unknown state "${name}"`)
  }
  function decide(
    state: Snapshot,
    { event: { type, data }, targets }: { event: Event; targets: Targets },
  ): Result {
    let input = data
    let previous
    for (const { to, map, resume, carries = true } of targets.pick?.(data) ?? targets) {
      const name = to ?? state.state
      const leaf = resume ? state.history?.[resume] : undefined
      if (resume && leaf?.state !== name) continue
      const fields = rowFor(name)[shape]
      if (map?.[read] !== previous) {
        previous = map?.[read]
        input = previous ? previous(state.data, data) : data
      }
      const value = map
        ? map(state.data, input)
        : fields || (carries && inferred.has(name))
          ? data
          : undefined
      if (map && value === skip) continue
      const enter = (data: unknown, outputs: readonly unknown[] = noOutputs) =>
        ({
          status: "accepted",
          kind: to === null ? "stay" : "enter",
          ...snapshot(leaf ?? { state: name, data }),
          outputs,
        }) as const
      // Only a mapper can make a decision. A payload is always data.
      const act =
        map && (value as { [decision]?: (accept: typeof enter) => Result } | null)?.[decision]
      const step: Result = act?.(enter) ?? enter(value)
      if (!production && "state" in step) {
        for (const { name: call } of step.starts ?? [])
          if (!jobs.some((job) => "asked" in job && job.name === call && job.from.has(name)))
            invalid(`"${name}" has no call "${call}" for ${state.state}.${type} to start`)
      }
      // History already contains parsed data.
      return !leaf && "state" in step ? (fields?.parse?.(step, state) ?? step) : step
    }
    return invalid(production ? "FSM3" : `No matching edge at ${state.state}.${type}`)
  }
  function settle(state: Snapshot) {
    rowFor(state.state)
    return flow.start?.(state) ?? state
  }
  flow.wrap?.()
  const first = settle(snapshot(entry))
  const finish = flow.finish ?? record
  function attempt(source: Snapshot | string, input: Event | string): Result {
    const state = typeof source === "string" ? snapshot(source) : source
    const event = toEvent(input)
    const branches = rowFor(state.state).routes.get(event.type)
    const step = branches ? decide(state, { event, targets: branches }) : ignored
    return finish?.(state, step) ?? step
  }
  // Pure, live and tree sends all build the same event.
  const actions: Bind = (state, { send, internal }) => {
    const methods: Record<string, (payload?: unknown) => unknown> = Object.create(bare)
    for (const [type, targets] of rowFor(state.state).routes)
      if (!internal?.has(type)) methods[type] = (payload) => send(message(type, payload), targets)
    return freeze(methods)
  }
  function next(state: Snapshot): object {
    return actions(state, {
      send(event) {
        const step = attempt(state, event)
        return step.status === "accepted"
          ? {
              ...step,
              get next() {
                return next(step)
              },
            }
          : step
      },
    })
  }
  return freeze({
    initial: snapshot(first),
    [shape]: rows,
    [startup]: (state?: Snapshot | string) =>
      state === undefined ? first : settle(snapshot(state)),
    [runtime]: flow,
    [bind]: actions,
    get next() {
      return next(first)
    },
    internal: freeze([...internal, ...replies.keys()]),
    // Arm deadlines before calling a service, preserving registration order within each kind.
    plans: freeze([...timers, ...jobs]),
    states: freeze([...rows.keys()]),
    edges: freeze(edges),
    attempt,
    step(source: Snapshot | string, input: Event | string) {
      const step = attempt(source, input)
      if (step.status === "ignored") {
        invalid(
          production
            ? "FSM5"
            : `"${snapshot(source).state}" cannot handle "${toEvent(input).type}". Use attempt instead.`,
        )
      }
      return step
    },
    can: (state: Snapshot | string, event: Event | string) =>
      attempt(state, event).status === "accepted",
  })
}
