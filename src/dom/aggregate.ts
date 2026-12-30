import { rawBrowser } from "../model.js"
import { derive, indexable, type Access } from "./bind.js"
import { change } from "./edit.js"
import { calculation, type Location } from "./trace.js"
import { transaction } from "./transaction.js"

declare const process: { env: { NODE_ENV?: string } }

type Plan<Table, Item, Value> = Access<Table, unknown, Value> & {
  key: (item: Item) => unknown
  path?: string
  site?: Location
  operation: "reduce" | "filter"
  fallback: () => number
  table: () => Table
  amount: (item: Item, value: Value) => number
}

type Line<Value> = { input: Value; amount: number }
type Membership = { keys: readonly unknown[]; positions: Map<unknown, number | "many"> }

function exact(value: number) {
  return Number.isSafeInteger(value) && value >= 0
}

// Nonnegative safe integers make every intermediate sum exact. Subtract the
// old contribution first so a replacement cannot overflow transiently.
export function aggregate<Table, Item, Value>(
  read: () => readonly Item[],
  { method, operation, fallback, table, select, amount, site, key, path }: Plan<Table, Item, Value>,
) {
  type Sum = {
    values: Table
    membership: Membership | undefined
    items: readonly Item[]
    lines: Line<Value>[]
    total: number
  }
  let committed: Sum | undefined
  return derive(() => {
    const items = read()
    function original() {
      if (!rawBrowser && process.env.NODE_ENV !== "production" && site)
        calculation(site, { kind: "rebuild", reason: "Empty collection or custom implementation" })
      const total = fallback()
      if (committed)
        transaction().writes.push(() => {
          committed = undefined
        })
      return total
    }
    if (
      !Array.isArray(items) ||
      Object.getPrototypeOf(items) !== Array.prototype ||
      Object.hasOwn(items, operation) ||
      !(0 in items)
    )
      return original()
    const values = table()
    if (!indexable(values, method)) return original()
    const previous = committed
    if (previous?.items === items) {
      // A key can occur more than once in a reduction. Check all inputs
      // for repeated keys, skipped snapshots and opaque replacements.
      const { membership } = previous
      const hint = membership && change(previous.values, values)
      const position = hint ? membership.positions.get(hint.key) : "many"
      let changed: { index: number; input: Value } | undefined
      const start = position === "many" ? 0 : (position ?? items.length)
      const end = typeof position === "number" ? position + 1 : items.length
      for (let i = start; i < end; i++) {
        const line = previous.lines[i]
        if (!line) continue
        const input = select(values, membership ? membership.keys[i] : key(items[i]!))
        if (Object.is(line.input, input)) continue
        if (changed) return rebuild("bulk")
        changed = { index: i, input }
      }
      transaction().writes.push(() => {
        previous.values = values
      })
      if (!changed) {
        if (!rawBrowser && process.env.NODE_ENV !== "production" && site)
          calculation(site, { kind: "reuse" })
        return previous.total
      }
      const { index, input } = changed
      const next = amount(items[index]!, input)
      const total = previous.total - previous.lines[index]!.amount + next
      if (!exact(next) || !exact(total)) return rebuild("arithmetic")
      if (!rawBrowser && process.env.NODE_ENV !== "production" && site)
        calculation(site, { kind: "line", index })
      transaction().writes.push(() => {
        previous.lines[index] = { input, amount: next }
        previous.total = total
      })
      return total
    }
    return rebuild("sequence")

    // A changed sequence, a bulk edit or inexact arithmetic needs a fresh
    // left fold in source order. Never publish speculative contributions.
    function rebuild(cause: "bulk" | "arithmetic" | "sequence") {
      const lines: Line<Value>[] = []
      // Share only the immutable sequence's key projection. Values and amounts
      // belong to the individual fold. A discarded preparation drops its memo.
      const { memo } = transaction()
      let paths = memo.get(items) as Map<string, Membership> | undefined
      const shared =
        previous?.items === items
          ? previous.membership
          : path === undefined
            ? undefined
            : paths?.get(path)
      // For an identity key (the empty path), the input array already holds the keys.
      const projection: unknown[] | undefined = path && !shared ? [] : undefined
      const membership: Membership | undefined =
        shared ??
        (path === undefined ? undefined : { positions: new Map(), keys: projection ?? items })
      let total = 0
      let cacheable = true
      for (let i = 0; i < items.length; i++) {
        if (!(i in items)) continue
        const item = items[i]!
        const id = shared ? shared.keys[i] : key(item)
        if (membership && !shared) {
          if (projection) projection[i] = id
          const { positions } = membership
          positions.set(id, positions.has(id) ? "many" : i)
        }
        const input = select(values, id)
        const value = amount(item, input)
        total += value
        if (cacheable && exact(value) && exact(total)) lines[i] = { input, amount: value }
        else cacheable = false
      }
      if (membership && !shared && path !== undefined) {
        if (!paths) memo.set(items, (paths = new Map()))
        paths.set(path, membership)
      }
      if (!rawBrowser && process.env.NODE_ENV !== "production" && site) {
        const reason =
          !cacheable || cause === "arithmetic"
            ? "Preserve arithmetic order"
            : cause === "bulk"
              ? "Multiple inputs changed"
              : previous
                ? "Item sequence changed"
                : "No committed contributions"
        calculation(site, { kind: "rebuild", reason })
      }
      transaction().writes.push(() => {
        committed = cacheable ? { items, lines, total, membership, values } : undefined
      })
      return total
    }
  })
}
