// Retain no chain of past snapshots. A second edit before this mount commits
// breaks the identity check and the ordinary scan observes both writes.
type Edit = { previous: WeakRef<object>; key: unknown }
let changes: WeakMap<object, Edit> | undefined

export function edit<T extends object>(before: object, { key, next }: { key: unknown; next: T }) {
  // A custom iterator can change any key while the constructor copies it.
  if (before && typeof before === "object" && (next instanceof Map || next instanceof Set)) {
    const proto = Object.getPrototypeOf(next)
    if (
      (proto === Map.prototype || proto === Set.prototype) &&
      Object.getPrototypeOf(before) === proto &&
      !Object.hasOwn(before, Symbol.iterator) &&
      !Object.hasOwn(before, "has") &&
      !Object.hasOwn(before, "get")
    ) {
      changes ??= new WeakMap()
      changes.set(next, { previous: new WeakRef(before), key })
    }
  }
  return next
}

export function change(before: unknown, next: unknown) {
  if (!changes || !before || !next || typeof next !== "object") return
  const hint = changes.get(next)
  return hint?.previous.deref() === before ? hint : undefined
}
