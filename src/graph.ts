import type { Flow } from "./automatic.js"
import { decision, shape, skip } from "./edge.js"
import { born } from "./journal.js"
import type { TimerPlan, Context, Branch, Outcome, Row } from "./activity.js"
import {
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
type Dispatch<T = Result> = (state: Snapshot, payload: unknown) => T

export const expand = Symbol()
export const compound = Symbol()
export type Definition = {
  initial: string | Snapshot
  states: Record<string, Row>
  internal?: readonly string[]
}

export function build(definition: Definition) {
  const nest = Object.values(definition.states)
    .map((row) => (row as Partial<Compound>)?.[compound])
    .find(Boolean)
  const made = (nest ?? compile)(definition)
  return (rawBrowser ? "production" : process.env.NODE_ENV) === "production" ? made : born(made)
}

type Compound = { [compound]: (definition: Definition) => ReturnType<typeof compile> }

export type Target = {
  to: string | null
  automatic?: true
  map?: (data: unknown, payload: unknown) => unknown
  /** Take the leaf that this group remembers, if it matches the destination. */
  resume?: string
}

// Public transitions and private outcomes share the same ordered-choice checks.
export function choices(choice: Outcome, location: string) {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const list: readonly Branch<unknown, unknown>[] = Array.isArray(choice) ? choice : [choice]
  if (!production && !list.length) invalid(`No targets at ${location}`)
  return Array.from(list, (branch, index) => {
    const target: Target = typeof branch === "string" ? { to: branch } : (branch as Target)
    if (!production && typeof target?.map !== "function") {
      if (target?.to === undefined || target.map) invalid(`Missing mapper at ${location}`)
      if (index + 1 < list.length) invalid(`Early fallback at ${location}`)
    }
    return target
  })
}

export function checkRow(row: unknown, name: string) {
  // A row without events can be the function that declares its data.
  if (!row || !(typeof row === "object" || shape in (row as object)) || Array.isArray(row))
    invalid(`Expected an event table for "${name}"`)
}

export function compile(
  { initial: entry, states: definitions, internal = [] }: Definition,
  record?: (from: Snapshot, step: Result) => Result,
) {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const jobs: Context["jobs"] = []
  const timers: TimerPlan[] = []
  const flow: Flow = { record }
  const states = new Map(Object.entries(definitions))
  const events = new Set<string>()
  const replies = new Map<string, object>()
  const edges: Edge<Snapshot, Event>[] = []
  type Route = Dispatch & { targets?: readonly Target[] }
  const rows = new Map<string, Map<string, Route>>()
  for (const [from, row] of states) {
    if (!production) checkRow(row, from)
    const routes = new Map<string, Route>()
    rows.set(from, routes)
    const route = (event: string, branches: readonly Target[]): Dispatch => {
      const location = production ? "" : from + "." + event
      const targets = new Set<string | null>()
      const compiled = branches.map<Dispatch<Result | undefined>>(
        ({ to: dest, map, automatic, resume }) => {
          const stay = dest === null
          const to = stay ? from : dest
          const kind = stay ? "stay" : "enter"
          const target = states.get(to)
          if (!target) invalid(production ? "FSM2" : `Unknown target "${to}" at ${location}`)
          if (!targets.has(dest)) {
            targets.add(dest)
            edges.push(freeze({ from, event, to, kind, ...(automatic && { automatic }) }))
          }
          const data = target[shape]
          // Most edges enter a state without data. They skip every check below.
          if (!map && !data && !resume)
            return () => ({ state: to, status: "accepted", kind, outputs: noOutputs })
          return (state, payload) => {
            if (resume) {
              const leaf = state.history?.[resume]
              // Saved data already passed its schema. A transform must not run twice.
              return leaf?.state === to
                ? { status: "accepted", kind, ...snapshot(leaf), outputs: noOutputs }
                : undefined
            }
            // Only a row that declares data keeps the payload of a bare destination.
            const next = map ? map(state.data, payload) : data && payload
            if (map && next === skip) return
            const enter = (value: unknown) =>
              snapshot({
                state: to,
                data: data?.parse ? data.parse(value, stay ? state.data : undefined) : value,
              })
            const decide = map && (next as { [decision]?: unknown } | null | undefined)?.[decision]
            return decide
              ? (decide as (target: { kind: "stay" | "enter"; enter: typeof enter }) => Result)({
                  kind,
                  enter,
                })
              : { status: "accepted", kind, ...enter(next), outputs: noOutputs }
          }
        },
      )
      return (state, payload) => {
        for (const choose of compiled) {
          const step = choose(state, payload)
          if (step) return step
        }
        invalid(production ? "FSM3" : `No matching edge at ${location}`)
      }
    }
    const add = (event: string, branches: readonly Target[]) => {
      const run: Route = route(event, branches)
      run.targets = branches
      routes.set(event, run)
    }
    for (const [name, value] of Object.entries(row)) {
      if (value?.[expand])
        value[expand]({ state: from, name, jobs, timers, replies, states, events, add, route, flow })
      else {
        if (!production) events.add(name)
        add(name, choices(value, production ? "" : from + "." + name))
      }
    }
  }
  if (!production) {
    for (const name of replies.keys())
      if (events.has(name)) invalid(`Event "${name}" conflicts with a reply`)
    for (const name of internal) if (!events.has(name)) invalid(`Unknown internal event "${name}"`)
  }
  function rowFor(name: string) {
    return rows.get(name) ?? invalid(production ? "FSM4" : `Unknown state "${name}"`)
  }
  function settle(state: Snapshot) {
    rowFor(state.state)
    return flow.start?.(state) ?? state
  }
  const first = settle(snapshot(entry))
  const finish = flow.finish ?? record
  function attempt(source: Snapshot | string, input: Event | string): Result {
    const state = typeof source === "string" ? snapshot(source) : source
    const { type, data } = toEvent(input)
    const step = rowFor(state.state).get(type)?.(state, data) ?? ignored
    return finish?.(state, step) ?? step
  }
  // Pure, live and tree sends all build the same event.
  const actions: Bind = (state, { send, internal }) => {
    const methods: Record<string, (payload?: unknown) => unknown> = Object.create(null)
    rowFor(state.state).forEach((route, type) => {
      if (!internal?.has(type)) methods[type] = (payload) => send(message(type, payload), route.targets)
    })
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
    [shape]: states,
    [startup]: (state?: Snapshot | string) => (state === undefined ? first : settle(snapshot(state))),
    [runtime]: flow,
    [bind]: actions,
    get next() {
      return next(first)
    },
    internal: freeze([...internal, ...replies.keys()]),
    // Arm deadlines before calling a service, preserving registration order within each kind.
    plans: freeze([...timers, ...jobs]),
    states: freeze([...states.keys()]),
    edges: freeze(edges),
    attempt,
    step(source: Snapshot | string, input: Event | string) {
      const step = attempt(source, input)
      if (step.status === "ignored") {
        const { state } = snapshot(source)
        invalid(
          production
            ? "FSM5"
            : `"${state}" cannot handle "${toEvent(input).type}". Use attempt instead.`,
        )
      }
      return step
    },
    can: (state: Snapshot | string, event: Event | string) =>
      attempt(state, event).status === "accepted",
  })
}
