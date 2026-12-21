import { expand, checkRow, compile, compound, type Definition, type Result } from "./graph.js"
import { historyModels, normalizeHistory, readHistory, withHistory } from "./history.js"
import { membership, invalid, startup, tagged, type Tagged } from "./model.js"
import { decision, deliver, shape, skip, type Batch, type Body } from "./edge.js"
import type { Context, Outcome, Row } from "./activity.js"

type Layout = Record<string, Group | Leaf>
type Leaf = Record<string, Row[string] | History> & Pick<Row, typeof shape>
type Group = { [compound]: unknown; initial: string; states: Layout; common: Leaf }
type Resolve = (name: string) => string
const resume = Symbol("history")
export type History<P extends string = string> = { readonly [resume]: P }
/** Resume the last leaf and its stored data. The first entry follows the group's initial path. */
export function history<const P extends string>(group: P): History<P> {
  return { [resume]: group }
}

type Position = Tagged & { readonly _history?: Record<string, Tagged> }
type Scope = {
  parent: Leaf
  resolve: Resolve
  shared: boolean
  lookup: Resolve
  source: (state: Position) => Tagged
}

function qualify(choice: Outcome, { resolve, source }: Scope): Outcome {
  function target(branch: Exclude<Outcome, readonly unknown[]>) {
    if (typeof branch === "string") return resolve(branch)
    if (typeof branch?.map !== "function") return branch
    const { to, map } = branch
    return {
      to: to === null ? null : resolve(to),
      map: (state: Tagged, event: unknown) => map(source(state), event),
    }
  }
  return Array.isArray(choice)
    ? choice.map(target)
    : target(choice as Exclude<Outcome, readonly unknown[]>)
}

// Resolve private outcomes at their declaration site too. Collect a parent's
// work once while exposing its private routes on every descendant.
function scoped(value: { [expand]: (context: Context) => void }, { resolve, shared, source }: Scope) {
  const scope = shared && "kind" in value ? new Set<string>() : undefined
  return {
    ...value,
    [expand](context: Context) {
      value[expand]({ ...context, resolve, source, scope })
      scope?.add(context.state)
    },
  }
}

function declared(value: Leaf[string]): value is { [expand]: (context: Context) => void } {
  return !!value && typeof value === "object" && expand in value
}

// Requests expand public handlers. Only work declarations own an activity name.
function activity(value: Leaf[string]) {
  return declared(value) && "kind" in value
}

function saved(value: Leaf[string]): value is History<string> {
  return !!value && typeof value === "object" && resume in value
}

function scope(row: Leaf, options: Scope) {
  if (!row || typeof row !== "object" || Array.isArray(row)) invalid("Expected an event table")
  const result: Leaf = Object.assign(Object.create(null), options.parent)
  for (const [name, value] of Object.entries(row)) {
    const inherited = result[name]
    if (inherited !== undefined && (activity(inherited) || activity(value)))
      invalid("Conflicting activity " + name)
    result[name] = saved(value)
      ? history(options.lookup(value[resume]))
      : declared(value)
        ? scoped(value, options)
        : qualify(value, options)
  }
  if (row[shape]) (result as Record<PropertyKey, unknown>)[shape] = row[shape]
  return result
}

export function hierarchy(definition: Definition): ReturnType<typeof compile> {
  const states: Record<string, Row> = Object.create(null)
  const groups: Record<string, ReturnType<typeof membership>> = Object.create(null)
  const entries = new Map<string, string>()
  function collect(rows: Layout, prefix: string): string[] {
    const tags: string[] = []
    for (const [name, row] of Object.entries(rows)) {
      if (!name || name.includes(".")) invalid("Expected a single state name: " + name)
      const path = prefix + name
      checkRow(row, path)
      if (compound in row) {
        const leaves = collect(row.states, path + ".")
        const first = path + "." + row.initial
        entries.set(path, entries.get(first) ?? first)
        groups[path] = membership(leaves)
        tags.push(...leaves)
      } else tags.push(path)
    }
    return tags
  }
  collect(definition.states, "")
  const remembered = new Set<string>()
  // Mappers consume the latest leaf. Only history-enabled charts
  // reserve this key, and the complete position still goes to record().
  function source(state: Position) {
    if (!remembered.size || !Object.hasOwn(state, "_history")) return state
    const { _history: _, ...leaf } = state
    return leaf
  }
  function record(from: Position, step: Result): Result {
    if (step._tag !== "accepted") return step
    let saved = readHistory(from)
    let leaf: Tagged | undefined
    for (const path of remembered) {
      const group = groups[path]!
      if (group.matches(from) && !group.matches(step.state)) {
        if (!leaf) {
          const { _history: _, ...rest } = from
          leaf = rest
        }
        saved = { ...saved, [path]: leaf }
      }
    }
    if (!saved && !Object.hasOwn(step.state, "_history")) return step
    const updated: Result = { ...step, state: withHistory(step.state, saved) }
    const send = (step as Batch<Tagged>)[deliver]
    if (send) Object.defineProperty(updated, deliver, { value: send })
    return updated
  }
  function restore(path: string): Outcome {
    const group = groups[path]
    if (!group) invalid("Unknown history group " + path)
    remembered.add(path)
    return [
      ...group.tags.map((to) => ({
        to,
        map(state: Position): Body {
          const leaf = readHistory(state)?.[path]
          if (leaf?._tag !== to) return skip
          // Stored fields are already schema outputs. A transform must not run twice.
          return {
            [decision]: () =>
              ({ _tag: "accepted", kind: "enter", state: { ...leaf }, outputs: [] }) as const,
          }
        },
      })),
      absolute(path),
    ]
  }
  // Only effective leaf handlers reserve history. Resolve names in the
  // declaring scope, then validate them after local overrides have won.
  function leaf(row: Leaf): Row {
    const result: Row = Object.create(null)
    for (const [name, value] of Object.entries(row)) {
      result[name] = saved(value) ? restore(value[resume]) : value
    }
    if (row[shape]) (result as Record<PropertyKey, unknown>)[shape] = row[shape]
    return result
  }
  function visit(
    rows: Layout,
    { prefix, outer, parent, common }: { prefix: string; outer: Resolve; parent: Leaf; common?: Leaf },
  ) {
    const lookup = (name: string) => (Object.hasOwn(rows, name) ? prefix + name : outer(name))
    const resolve = (name: string) => absolute(lookup(name))
    const inherited = common ? scope(common, { parent, resolve, shared: true, lookup, source }) : parent
    for (const [name, row] of Object.entries(rows)) {
      const path = prefix + name
      if (compound in row) {
        visit(row.states, {
          prefix: path + ".",
          outer: lookup,
          parent: inherited,
          common: row.common,
        })
      } else
        states[path] = leaf(scope(row, { parent: inherited, resolve, shared: false, lookup, source }))
    }
  }
  const absolute = (name: string) => entries.get(name) ?? name
  visit(definition.states, { prefix: "", outer: (name) => name, parent: {} })
  const raw = typeof definition.initial === "string" ? absolute(definition.initial) : definition.initial
  const initial = remembered.size ? normalizeHistory(tagged(raw)) : raw
  const compiled = compile({ ...definition, initial, states }, remembered.size ? record : undefined)
  const built = Object.freeze({
    ...compiled,
    ...(remembered.size && {
      [startup]: (state?: Tagged) => compiled[startup](state && normalizeHistory(state)),
    }),
    groups: Object.freeze(groups),
  })
  if (remembered.size) historyModels.set(built, Object.freeze([...remembered]))
  return built
}
