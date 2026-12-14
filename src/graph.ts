import { decision, shape, skip, type Body } from "./edge.js"
import type { TimerPlan, Context, Branch, Entry, Row } from "./activity.js"
import { bind, invalid, names, tagged, type Edge, type Step, type Tagged } from "./model.js"

const ignored = Object.freeze({ _tag: "ignored" } as const)
const noOutputs = Object.freeze([])

type Reply = Tagged & Partial<Record<"value" | "error", unknown>>
type Result = Step<Tagged, Tagged, unknown>
type Dispatch<T = Result> = (state: Tagged, event: Reply) => T

export type Definition = {
  initial: Tagged | string
  states: Record<string, Row>
  internal?: readonly string[]
}

export function build({ initial: entry, states: definitions, internal = [] }: Definition) {
  const jobs: Context["jobs"] = []
  const children: Context["children"] = new Map()
  const timers: TimerPlan[] = []
  const initial = tagged<Tagged>(entry)
  const states = new Map(Object.entries(definitions))
  const events = new Set<string>()
  const replies = new Map<string, Entry["owner"]>()
  const edges: Edge<Tagged, Tagged>[] = []
  const rows = new Map<string, Map<string, Dispatch>>()
  for (const [from, row] of states) {
    if (!row || typeof row !== "object" || Array.isArray(row))
      invalid(`Expected an event table for "${from}"`)
    const routes = new Map<string, Dispatch>()
    rows.set(from, routes)
    const add = (event: string, { choice: fallback, field, match, owner }: Entry) => {
      if (field === undefined && !owner) events.add(event)
      else {
        if (replies.has(event) && (!owner || replies.get(event) !== owner))
          invalid(`Duplicate activity "${event}"`)
        replies.set(event, owner)
      }
      const location = from + "." + event
      const targets = new Set<string | null>()
      const compiled: Dispatch<Result | undefined>[] = []
      const entries = match ? Object.entries(match) : [[undefined, fallback] as const]
      for (const [label, choice] of entries) {
        const choices: readonly Branch<Tagged, unknown>[] = Array.isArray(choice) ? choice : [choice]
        if (!choices.length) invalid(`No targets at ${location}`)
        for (const [index, branch] of choices.entries()) {
          const bare = typeof branch === "string"
          const map = bare ? undefined : branch?.map
          if (bare ? index + 1 !== choices.length : typeof map !== "function")
            invalid(`${bare ? "Early fallback" : "Missing mapper"} at ${location}`)
          const dest = bare ? branch : branch?.to
          const to = dest === null ? from : dest
          const kind = dest === null ? "stay" : "enter"
          const target = states.get(to)
          if (!target) invalid(`Unknown target "${to}" at ${location}`)
          if (!targets.has(dest)) edges.push(Object.freeze({ from, event, to, kind }))
          targets.add(dest)
          const { project, parse } = target[shape] ?? {}
          const enter = (fields: object) => ({ ...(parse ? parse(fields) : fields), _tag: to })
          compiled.push((state, event) => {
            const arg = field === null ? undefined : field ? event[field] : event
            if (
              label !== undefined &&
              (arg && typeof arg === "object" && "_tag" in arg ? arg._tag : arg) !== label
            )
              return
            const body: Body = map
              ? map(state, arg)
              : (project?.(field === undefined ? event : state) ?? {})
            if (body === skip) return
            if (!body || typeof body !== "object" || body instanceof Promise)
              invalid(`Invalid decision at ${location}`)
            return (
              body[decision]?.({ kind, enter }) ?? {
                _tag: "accepted",
                kind,
                state: enter(body),
                outputs: noOutputs,
              }
            )
          })
        }
      }
      if (!compiled.length) invalid(`No targets at ${location}`)
      routes.set(event, (state, input) => {
        for (const choose of compiled) {
          const step = choose(state, input)
          if (step) return step
        }
        invalid(`No matching edge at ${location}`)
      })
    }
    for (const [name, value] of Object.entries(row)) {
      if (value && typeof value === "object" && "expand" in value)
        value.expand({ state: from, name, jobs, timers, children, reply: add })
      else add(name, { choice: value })
    }
  }
  for (const name of replies.keys())
    if (events.has(name)) invalid(`Event "${name}" conflicts with a reply`)
  for (const name of internal) if (!events.has(name)) invalid(`Unknown internal event "${name}"`)

  function rowFor(state: Tagged) {
    const row = rows.get(state._tag)
    if (!row) invalid(`Unknown state "${state._tag}"`)
    return row
  }
  rowFor(initial)
  function attempt(source: Tagged | string, input: Tagged | string): Result {
    const state = tagged<Tagged>(source)
    const event = tagged<Tagged>(input)
    return rowFor(state).get(event._tag)?.(state, event) ?? ignored
  }
  function next(state: Tagged): ReturnType<typeof bind> {
    return bind(rowFor(state).keys(), {
      send(event) {
        const step = attempt(state, event)
        if (step._tag !== "accepted") return step
        return {
          ...step,
          get next() {
            return next(step.state)
          },
        }
      },
    })
  }
  return Object.freeze({
    initial,
    [names]: (state: Tagged) => rowFor(state).keys(),
    get next() {
      return next(initial)
    },
    internal: Object.freeze([...internal, ...replies.keys()]),
    // Arm deadlines before calling a service, preserving registration order within each kind.
    plans: Object.freeze([...timers, ...jobs]),
    states: Object.freeze([...rows.keys()]),
    edges: Object.freeze(edges),
    attempt,
    step(source: Tagged | string, input: Tagged | string) {
      const step = attempt(source, input)
      if (step._tag === "ignored") {
        const from = tagged<Tagged>(source)._tag
        const event = tagged<Tagged>(input)._tag
        invalid(`"${from}" cannot handle "${event}". Use attempt instead.`)
      }
      return step
    },
    can: (state: Tagged | string, event: Tagged | string) => attempt(state, event)._tag === "accepted",
  })
}
