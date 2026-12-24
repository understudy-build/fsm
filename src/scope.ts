import type { Context, Outcome, Row } from "./activity.js"
import type { Definition as Rows, InvalidRows } from "./author.js"
import { deliver, shape, type Batch } from "./edge.js"
import { expand, checkRow, compile, compound, type Definition, type Result } from "./graph.js"
import { claim, declared, inherit, share } from "./group.js"
import type { Compound, Locals, Common } from "./hierarchy.js"
import { historyModels } from "./history.js"
import { membership, invalid, snapshot, type Snapshot } from "./model.js"

type Layout = Record<string, Group | Row>
type Group = { [compound]: unknown; initial?: string; states: Layout; common: Row }
type Resolve = (name: string) => string
const resume = Symbol("history")
export type History<P extends string = string> = { readonly [resume]: P }
/** Resume the last leaf and its stored data. The first entry follows the group's initial path. */
export function history<const P extends string>(group: P): History<P> {
  return { [resume]: group }
}

/** Attach a group as a named row, and put its name in front of its states. Its initial child can itself be nested. */
export function nest<const T extends Rows, const I extends Locals<T>>(
  initial: I & (keyof InvalidRows<NoInfer<T>> extends never ? unknown : never),
  states: T,
): <const C extends Common<T> = {}>(common?: C) => Compound<I, T, C>
export function nest(initial: string, states: Rows): unknown {
  return (common: object = {}) => ({ [compound]: hierarchy, initial, states, common })
}

type Scope = {
  resolve: Resolve
  shared: boolean
  lookup: Resolve
}

function qualify(choice: Outcome, { resolve }: Scope): Outcome {
  function target(branch: Exclude<Outcome, readonly unknown[]>) {
    if (typeof branch === "string") return resolve(branch)
    if (branch?.to === undefined) return branch
    return { ...branch, to: branch.to === null ? null : resolve(branch.to) }
  }
  return Array.isArray(choice)
    ? choice.map(target)
    : target(choice as Exclude<Outcome, readonly unknown[]>)
}

// Resolve private outcomes at their declaration site too. Collect a parent's
// work once while exposing its private routes on every descendant.
function scoped(value: { [expand]: (context: Context) => void }, { resolve, shared }: Scope) {
  const local = {
    ...value,
    [expand]: (context: Context) => value[expand]({ ...context, resolve }),
  }
  return shared ? share(local) : local
}

function saved(value: Row[string] | History): value is History<string> {
  return !!value && typeof value === "object" && resume in value
}

function scope(parent: Row, row: Row, options: Scope): Row {
  return inherit(parent, row, (value) =>
    saved(value)
      ? history(options.lookup(value[resume]))
      : declared(value)
        ? scoped(value, options)
        : qualify(value, options),
  )
}

// A flat group adds no segment, so its states are siblings of the group itself.
function locals(rows: Layout): string[] {
  return Object.entries(rows).flatMap(([name, row]) =>
    compound in row && row.initial === undefined ? locals(row.states) : name,
  )
}

export function hierarchy(definition: Definition): ReturnType<typeof compile> {
  const states: Record<string, Row> = Object.create(null)
  const groups: Record<string, ReturnType<typeof membership>> = Object.create(null)
  const entries = new Map<string, string>()
  const claimed = new Set<string>()
  function collect(rows: Layout, prefix: string): string[] {
    return Object.entries(rows).flatMap(([name, row]) => {
      if (!name || name.includes(".")) invalid("Expected a single state name: " + name)
      const path = prefix + name
      checkRow(row, path)
      claim(claimed, path)
      if (!(compound in row)) return path
      const { initial } = row
      const leaves = collect(row.states, initial === undefined ? prefix : path + ".")
      if (initial !== undefined) {
        const first = path + "." + initial
        const entry = entries.get(first) ?? first
        if (!leaves.includes(entry)) invalid("Unknown group initial state " + initial)
        entries.set(path, entry)
      }
      groups[path] = membership(leaves)
      return leaves
    })
  }
  collect(definition.states, "")
  const remembered = new Set<string>()
  function record(from: Snapshot, step: Result): Result {
    if (step.status !== "accepted") return step
    let saved: Record<string, Snapshot | undefined> | undefined
    for (const path of remembered) {
      const group = groups[path]!
      if (group.matches(from) && !group.matches(step)) {
        const next = (saved ??= { ...from.history })
        next[path] = snapshot({ state: from.state, data: from.data })
      }
    }
    const history = saved ?? from.history
    if (!history) return step
    const updated: Result = { ...step, history }
    const send = (step as Batch<unknown>)[deliver]
    if (send) Object.defineProperty(updated, deliver, { value: send })
    return updated
  }
  function restore(path: string): Row[string] {
    const group = entries.has(path) && groups[path]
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
  function leaf(row: Row): Row {
    const result: Row = Object.create(null)
    for (const [name, value] of Object.entries(row)) {
      result[name] = saved(value) ? restore(value[resume]) : value
    }
    if (row[shape]) (result as Record<PropertyKey, unknown>)[shape] = row[shape]
    return result
  }
  function visit(
    rows: Layout,
    { prefix, lookup, parent }: { prefix: string; lookup: Resolve; parent: Row },
  ) {
    const resolve = (name: string) => absolute(lookup(name))
    for (const [name, row] of Object.entries(rows)) {
      const path = prefix + name
      if (!(compound in row)) {
        states[path] = leaf(scope(parent, row, { resolve, shared: false, lookup }))
        continue
      }
      checkRow(row.common, path)
      const inner = row.initial === undefined ? undefined : new Set(locals(row.states))
      const find = inner
        ? (name: string) => (inner.has(name) ? path + "." + name : lookup(name))
        : lookup
      visit(row.states, {
        prefix: inner ? path + "." : prefix,
        lookup: find,
        parent: scope(parent, row.common, {
          resolve: (name) => absolute(find(name)),
          shared: true,
          lookup: find,
        }),
      })
    }
  }
  const absolute = (name: string) => entries.get(name) ?? name
  visit(definition.states, { prefix: "", lookup: (name) => name, parent: {} })
  const first = snapshot(definition.initial)
  const initial = { ...first, state: absolute(first.state) }
  const compiled = compile({ ...definition, initial, states }, remembered.size ? record : undefined)
  const built = Object.freeze({ ...compiled, groups: Object.freeze(groups) })
  if (remembered.size) historyModels.set(built, Object.freeze([...remembered]))
  return built
}
