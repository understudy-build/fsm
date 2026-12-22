import { expand, checkRow, compile, compound, type Definition, type Result } from "./graph.js"
import { historyModels } from "./history.js"
import { membership, invalid, snapshot, type Snapshot } from "./model.js"
import { deliver, shape, type Batch } from "./edge.js"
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

type Scope = {
  parent: Leaf
  resolve: Resolve
  shared: boolean
  lookup: Resolve
}

function qualify(choice: Outcome, { resolve }: Scope): Outcome {
  function target(branch: Exclude<Outcome, readonly unknown[]>) {
    if (typeof branch === "string") return resolve(branch)
    if (typeof branch?.map !== "function") return branch
    return { ...branch, to: branch.to === null ? null : resolve(branch.to) }
  }
  return Array.isArray(choice)
    ? choice.map(target)
    : target(choice as Exclude<Outcome, readonly unknown[]>)
}

// Resolve private outcomes at their declaration site too. Collect a parent's
// work once while exposing its private routes on every descendant.
function scoped(value: { [expand]: (context: Context) => void }, { resolve, shared }: Scope) {
  const scope = shared && "kind" in value ? new Set<string>() : undefined
  return {
    ...value,
    [expand](context: Context) {
      value[expand]({ ...context, resolve, scope })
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
    const names: string[] = []
    for (const [name, row] of Object.entries(rows)) {
      if (!name || name.includes(".")) invalid("Expected a single state name: " + name)
      const path = prefix + name
      checkRow(row, path)
      if (compound in row) {
        const leaves = collect(row.states, path + ".")
        const first = path + "." + row.initial
        entries.set(path, entries.get(first) ?? first)
        groups[path] = membership(leaves)
        names.push(...leaves)
      } else names.push(path)
    }
    return names
  }
  collect(definition.states, "")
  const remembered = new Set<string>()
  function record(from: Snapshot, step: Result): Result {
    if (step.status !== "accepted") return step
    let saved = from.history
    for (const path of remembered) {
      const group = groups[path]!
      if (group.matches(from) && !group.matches(step)) {
        saved = { ...saved, [path]: snapshot({ state: from.state, data: from.data }) }
      }
    }
    if (!saved) return step
    const updated: Result = { ...step, history: saved }
    const send = (step as Batch<unknown>)[deliver]
    if (send) Object.defineProperty(updated, deliver, { value: send })
    return updated
  }
  function restore(path: string): Row[string] {
    const group = groups[path]
    if (!group) invalid("Unknown history group " + path)
    remembered.add(path)
    return {
      [expand]({ events, name, add }: Context) {
        events.add(name)
        add(name, [...group.names.map((to) => ({ to, resume: path })), { to: absolute(path) }])
      },
    }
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
    const inherited = common ? scope(common, { parent, resolve, shared: true, lookup }) : parent
    for (const [name, row] of Object.entries(rows)) {
      const path = prefix + name
      if (compound in row) {
        visit(row.states, {
          prefix: path + ".",
          outer: lookup,
          parent: inherited,
          common: row.common,
        })
      } else states[path] = leaf(scope(row, { parent: inherited, resolve, shared: false, lookup }))
    }
  }
  const absolute = (name: string) => entries.get(name) ?? name
  visit(definition.states, { prefix: "", outer: (name) => name, parent: {} })
  const initial = absolute(definition.initial)
  const compiled = compile({ ...definition, initial, states }, remembered.size ? record : undefined)
  const built = Object.freeze({ ...compiled, groups: Object.freeze(groups) })
  if (remembered.size) historyModels.set(built, Object.freeze([...remembered]))
  return built
}
