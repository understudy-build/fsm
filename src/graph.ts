import type { Flow } from "./automatic.js"
import { decision, shape, skip, type Body } from "./edge.js"
import type { TimerPlan, Context, Branch, Outcome, Row } from "./activity.js"
import {
  bind,
  rawBrowser,
  invalid,
  payload,
  type Bind,
  plain,
  runtime,
  startup,
  tagged,
  type Edge,
  type Step,
  type Tagged,
} from "./model.js"

declare const process: { env: { NODE_ENV?: string } }

const freeze = Object.freeze
const ignored = freeze({ _tag: "ignored" } as const)
const noOutputs = freeze([])

export type Result = Step<Tagged, Tagged, unknown>
type Dispatch<T = Result> = (state: Tagged, event: Tagged) => T

export const expand = Symbol()
export const compound = Symbol()
export type Definition = {
  initial: Tagged | string
  states: Record<string, Row>
  internal?: readonly string[]
}

export function build(definition: Definition) {
  for (const row of Object.values(definition.states)) {
    const nest = (row as Partial<Compound>)?.[compound]
    if (nest) return nest(definition)
  }
  return compile(definition)
}

type Compound = { [compound]: (definition: Definition) => ReturnType<typeof compile> }

export type Target = {
  to: string | null
  until?: readonly string[]
  automatic?: true
  map?: (state: Tagged, event: unknown) => Body
}

// Public transitions and private outcomes share the same ordered-choice checks.
export function choices(choice: Outcome, location: string) {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const list: readonly Branch<Tagged, unknown>[] = Array.isArray(choice) ? choice : [choice]
  if (!production && !list.length) invalid(`No targets at ${location}`)
  return Array.from(list, (branch, index): Target => {
    if (typeof branch === "string") {
      if (!production && index + 1 < list.length) invalid(`Early fallback at ${location}`)
      return { to: branch }
    }
    if (!production && typeof branch?.map !== "function") invalid(`Missing mapper at ${location}`)
    return { to: branch.to, map: branch.map }
  })
}

export function checkRow(row: unknown, name: string) {
  if (!row || typeof row !== "object" || Array.isArray(row))
    invalid(`Expected an event table for "${name}"`)
}

export function compile(
  { initial: entry, states: definitions, internal = [] }: Definition,
  record?: (from: Tagged, step: Result) => Result,
) {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const jobs: Context["jobs"] = []
  const timers: TimerPlan[] = []
  const flow: Flow = { record }
  const states = new Map(Object.entries(definitions))
  const events = new Set<string>()
  const replies = new Map<string, object>()
  const edges: Edge<Tagged, Tagged>[] = []
  type Route = Dispatch & { direct?: Target | undefined }
  const rows = new Map<string, Map<string, Route>>()
  for (const [from, row] of states) {
    if (!production) checkRow(row, from)
    const routes = new Map<string, Route>()
    rows.set(from, routes)
    const route = (event: string, branches: readonly Target[]): Dispatch => {
      const location = production ? "" : from + "." + event
      const targets = new Set<string | null>()
      const compiled = branches.map<Dispatch<Result | undefined>>(({ to: dest, map, automatic }) => {
        const stay = dest === null
        const to = stay ? from : dest
        const kind = stay ? "stay" : "enter"
        const target = states.get(to)
        if (!target) invalid(production ? "FSM2" : `Unknown target "${to}" at ${location}`)
        if (!targets.has(dest)) {
          targets.add(dest)
          edges.push(freeze({ from, event, to, kind, ...(automatic && { automatic }) }))
        }
        const fields = target[shape]
        if (!map && !fields)
          return () => ({ _tag: "accepted", kind, state: { _tag: to }, outputs: noOutputs })
        return (state, event) => {
          const enter = (body: object) => {
            const data = fields?.parse?.(body, stay ? state : undefined) ?? body
            if (!plain(data)) invalid(production ? "FSM1" : `Invalid decision at ${location}`)
            return { ...data, _tag: to }
          }
          const body: Body = map ? map(state, event) : fields!.project(event)
          if (body === skip) return
          if (!plain(body)) invalid(production ? "FSM1" : `Invalid decision at ${location}`)
          return (
            (map && body[decision]?.({ kind, enter })) ?? {
              _tag: "accepted",
              kind,
              state: enter(body),
              outputs: noOutputs,
            }
          )
        }
      })
      return (state, input) => {
        for (const choose of compiled) {
          const step = choose(state, input)
          if (step) return step
        }
        invalid(production ? "FSM3" : `No matching edge at ${location}`)
      }
    }
    const add = (event: string, branches: readonly Target[]) => {
      const run: Route = route(event, branches)
      if (!Array.isArray(row[event])) run.direct = branches[0]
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
  function rowFor(state: Tagged) {
    return rows.get(state._tag) ?? invalid(production ? "FSM4" : `Unknown state "${state._tag}"`)
  }
  function settle(state: Tagged) {
    rowFor(state)
    return flow.start?.(state) ?? { state }
  }
  const first = settle(tagged<Tagged>(entry))
  const finish = flow.finish ?? record
  function attempt(source: Tagged | string, input: Tagged | string): Result {
    const state = tagged<Tagged>(source)
    const event = tagged<Tagged>(input)
    const step = rowFor(state).get(event._tag)?.(state, event) ?? ignored
    return finish?.(state, step) ?? step
  }
  // Pure, live and tree actions all tag the same checked payload.
  const actions: Bind = (state, { send, internal }) => {
    const methods: Record<string, (value?: unknown) => unknown> = Object.create(null)
    rowFor(state).forEach((route, _tag) => {
      if (!internal?.has(_tag))
        methods[_tag] = (value) =>
          send({ ...(value === undefined ? {} : payload(value)), _tag }, route.direct)
    })
    return freeze(methods)
  }
  function next(state: Tagged): object {
    return actions(state, {
      send(event) {
        const step = attempt(state, event)
        return step._tag === "accepted"
          ? {
              ...step,
              get next() {
                return next(step.state)
              },
            }
          : step
      },
    })
  }
  return freeze({
    initial: first.state,
    [shape]: states,
    [startup]: (state?: Tagged) => (state ? settle(state) : first),
    [runtime]: flow,
    [bind]: actions,
    get next() {
      return next(first.state)
    },
    internal: freeze([...internal, ...replies.keys()]),
    // Arm deadlines before calling a service, preserving registration order within each kind.
    plans: freeze([...timers, ...jobs]),
    states: freeze([...states.keys()]),
    edges: freeze(edges),
    attempt,
    step(source: Tagged | string, input: Tagged | string) {
      const step = attempt(source, input)
      if (step._tag === "ignored")
        invalid(
          production
            ? "FSM5"
            : `"${tagged(source)._tag}" cannot handle "${tagged(input)._tag}". Use attempt instead.`,
        )
      return step
    },
    can: (state: Tagged | string, event: Tagged | string) => attempt(state, event)._tag === "accepted",
  })
}
