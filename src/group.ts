import type { Row } from "./activity.js"
import type { Definition, InvalidRows } from "./author.js"
import { checkRow, compile, compound, type Definition as Table } from "./graph.js"
import type { Common, Draft, Group } from "./hierarchy.js"
import { membership, invalid } from "./model.js"
import { claim, inherit, share } from "./scope.js"

// Every row has to be a table that is always there.
type Sound<T> = Required<T> & InvalidRows<T>
// Resolves to unknown for sound rows. TypeScript would otherwise expect each row to have the type it
// finds here, and that hides the data declared by `data<Data>` from the work in the row.
type CheckRows<T> = [keyof T & string] extends [never]
  ? never
  : [T] extends [Sound<T>]
    ? unknown
    : Sound<T>

/**
 * Share events and work across states. The states keep the names you write, and
 * `machine.groups` tests whether one of them is active. A local event handler always wins.
 */
export function group<const T extends Definition, H, const C extends Common<H> = {}>(
  states: T & Draft<H> & NoInfer<CheckRows<T>>,
  common?: C,
): Group<T, C>
export function group(states: Definition, common: object = {}): unknown {
  if (!Object.keys(states).length) invalid("A group needs at least one state")
  return { [compound]: flatten, states, common }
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
