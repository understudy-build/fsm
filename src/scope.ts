import type { Context, Row } from "./activity.js"
import { shape } from "./edge.js"
import { expand } from "./graph.js"
import { invalid } from "./model.js"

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
