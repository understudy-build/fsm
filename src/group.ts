import type { Definition, InvalidRows } from "./author.js"
import type { Context, Local, Row } from "./activity.js"
import type { Group, Stored } from "./hierarchy.js"
import { membership, invalid } from "./model.js"
import { shape } from "./edge.js"
import { checkRow, compile, compound, expand, type Definition as Table } from "./graph.js"

// Every row has to be a table that is always there.
type Sound<T> = Required<T> & InvalidRows<T>
// Resolves to unknown for sound rows. TypeScript would otherwise expect each row to have the type it
// finds here, and that hides the data declared by `state<Data>()` from the work in the row.
type CheckRows<T> = [keyof T & string] extends [never]
  ? never
  : [T] extends [Sound<T>]
    ? unknown
    : Sound<T>

/**
 * Share events and work across states. The states keep the names you write, and
 * `machine.groups` tests whether one of them is active. A local event handler always wins.
 */
export function group<const T extends Definition, const C extends Local<Stored<T[keyof T]>> = {}>(
  states: T & NoInfer<CheckRows<T>>,
  common?: C,
): Group<T, C>
export function group(states: Definition, common: object = {}): unknown {
  if (!Object.keys(states).length) invalid("A group needs at least one state")
  return { [compound]: flatten, states, common }
}

type Declared = { [expand]: (context: Context) => void }
export function declared(value: unknown): value is Declared {
  return !!value && typeof value === "object" && expand in value
}

// Requests expand public handlers. Only work declarations own an activity name.
function activity(value: unknown) {
  return declared(value) && "kind" in value
}

/** Give shared work one lifetime across every state that inherits it. */
export function share<T>(value: T): T {
  if (!activity(value)) return value
  const scope = new Set<string>()
  return {
    ...value,
    [expand](context: Context) {
      ;(value as Declared)[expand]({ ...context, scope })
      scope.add(context.state)
    },
  }
}

/** Lay a row over what its groups share. An event can be replaced, a running activity cannot. */
export function inherit(
  parent: Row,
  row: Row,
  read: (value: Row[string]) => unknown = (value) => value,
): Row {
  const result = Object.assign(Object.create(null), parent)
  for (const [name, value] of Object.entries(row)) {
    const inherited = result[name]
    if (inherited !== undefined && (activity(inherited) || activity(value)))
      invalid("Conflicting activity " + name)
    result[name] = read(value)
  }
  if (shape in row) result[shape] = row[shape]
  return result
}

/** Names of states and groups share one space, so no declaration can replace another. */
export function claim(names: Set<string>, name: string) {
  if (names.has(name)) invalid(`Duplicate state name "${name}"`)
  names.add(name)
}

type Rows = Record<string, Row | Entry>
type Entry = {
  [compound]: (definition: Table) => ReturnType<typeof compile>
  states: Rows
  common: Row
}

// Flat groups keep every name and target as written, so they need no scopes or histories.
function flatten(definition: Table): ReturnType<typeof compile> {
  const states: Record<string, Row> = Object.create(null)
  const groups: Record<string, ReturnType<typeof membership>> = Object.create(null)
  const names = new Set<string>()
  let nested: Entry[typeof compound] | undefined
  function visit(rows: Rows, parent: Row): string[] {
    return Object.entries(rows).flatMap(([name, row]) => {
      checkRow(row, name)
      claim(names, name)
      if (!(compound in row)) {
        states[name] = inherit(parent, row)
        return name
      }
      if (row[compound] !== flatten) {
        nested = row[compound]
        return name
      }
      checkRow(row.common, name)
      const members = visit(row.states, inherit(parent, row.common, share))
      groups[name] = membership(members)
      return members
    })
  }
  visit(definition.states, {})
  // A nested group brings its own compiler, which also reads flat groups.
  if (nested) return nested(definition)
  return Object.freeze({ ...compile({ ...definition, states }), groups: Object.freeze(groups) })
}
