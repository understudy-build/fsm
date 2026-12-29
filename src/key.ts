// Build a graph of data-only arrays. Assign reference numbers in traversal order
// *after* sorting collections, so an alias cannot encode their insertion order.
function serialize(root: unknown, anchors?: ReadonlyMap<object, number>): string {
  const refs = new Map<object, number>()
  return JSON.stringify(root, (_, value: unknown) => {
    if (!Array.isArray(value)) return value
    const anchor = anchors?.get(value)
    if (anchor !== undefined) return ["anchor", anchor]
    const seen = refs.get(value)
    if (seen !== undefined) return ["ref", seen]
    refs.set(value, refs.size)
    return value
  })
}

function sorted(items: unknown[], anchors: ReadonlyMap<object, number>) {
  return items
    .map((item) => ({ item, key: serialize(item, anchors) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ item }) => item)
}

/**
 * Equal keys mean equal data. Never evaluate a state getter or call a user-defined toJSON. With
 * `identify` they also mean that a machine cannot tell the data apart: the order of a Map, a Set or
 * the fields of an object counts, and so does the number that this gives to an object.
 */
export function structuralKey(
  state: unknown,
  identify?: (value: object) => number | undefined,
): string {
  const nodes = new Map<object, unknown[]>()
  const collections: { node: unknown[]; items: unknown[] }[] = []
  function unsupported(): never {
    throw new TypeError("Unsupported state value. Supply a key function.")
  }
  function encode(value: unknown, depth: number): unknown {
    if (depth > 512) unsupported()
    switch (typeof value) {
      case "string":
      case "boolean":
        return value
      case "undefined":
        return ["undefined"]
      case "number":
        return ["number", Object.is(value, -0) ? "-0" : String(value)]
      case "bigint":
        return ["bigint", String(value)]
      case "object":
        break
      case "function":
      case "symbol":
        unsupported()
    }
    if (value === null) return null
    const seen = nodes.get(value)
    if (seen) return seen
    const node: unknown[] = []
    nodes.set(value, node)
    const identity = identify?.(value)
    if (identity !== undefined) node.push("identity", identity)
    const prototype = Object.getPrototypeOf(value)
    if (Object.getOwnPropertySymbols(value).length) unsupported()
    const own = Object.getOwnPropertyNames(value)
    const child = (item: unknown) => encode(item, depth + 1)
    if (!own.length && prototype === Date.prototype && value instanceof Date)
      node.push("date", String(value.getTime()))
    else if (!own.length && prototype === Map.prototype && value instanceof Map) {
      node.push("map")
      collections.push({ node, items: Array.from(value, ([k, v]) => [child(k), child(v)]) })
    } else if (!own.length && prototype === Set.prototype && value instanceof Set) {
      node.push("set")
      collections.push({ node, items: Array.from(value, child) })
    } else if (prototype === RegExp.prototype && value instanceof RegExp && own.length === 1)
      node.push("regexp", value.source, value.flags, ...(identify ? [child(value.lastIndex)] : []))
    else {
      const error = value instanceof Error
      const kind = error
        ? "error"
        : prototype === Object.prototype
          ? "object"
          : prototype === null
            ? "dictionary"
            : prototype === Array.prototype && Array.isArray(value)
              ? "array"
              : unsupported()
      // Error.stack is host-specific and may be lazy. The name and message
      // can be inherited, while cause is usually non-enumerable.
      const fields = error ? [...new Set(["name", "message", "cause", ...Object.keys(value)])] : own
      if (identify) {
        // A machine can see what these hide from the key.
        const shown = new Set([...Object.keys(value), ...(error ? [...fields, "stack"] : [])])
        if (kind === "array") shown.add("length")
        if (own.some((name) => !shown.has(name))) unsupported()
        if (error && !Object.hasOwn(prototype, "name")) unsupported()
      }
      node.push(
        kind,
        (identify ? fields : fields.sort()).map((key) => {
          let owner: object | null = value
          if (error)
            while (owner && !Object.hasOwn(owner, key)) owner = Object.getPrototypeOf(owner)
          const field = owner && Object.getOwnPropertyDescriptor(owner, key)
          if (field && !("value" in field)) unsupported()
          return [key, child(field?.value)]
        }),
      )
    }
    return node
  }
  const root = encode(state, 0)
  if (identify) for (const { node, items } of collections) node.push(items)
  else if (collections.length) {
    // Number references reachable through ordered fields first. A selected item
    // can then be distinguished from an equal-looking sibling in an unordered set.
    const anchors = new Map<object, number>()
    function index(value: unknown) {
      if (!Array.isArray(value) || anchors.has(value)) return
      anchors.set(value, anchors.size)
      for (const child of value) index(child)
    }
    index(root)
    // Children were collected before their enclosing map or set.
    for (const { node, items } of collections) node.push(sorted(items, anchors))
  }
  return serialize(root)
}
