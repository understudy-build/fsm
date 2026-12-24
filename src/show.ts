import { plain } from "./model.js"

/** The names whose values a reader should not see. The inspector sets it while it draws. */
export const mask: { hides?: ((name: string) => boolean) | undefined } = {}
/** Write a value that has a name. */
export const showAs = (name: string, value: unknown, room?: number) =>
  mask.hides?.(name) ? "(hidden)" : show(value, room)

/** Write a value on one line, without running its getters, for a reader and not for a parser. */
export function show(value: unknown, room = 80): string {
  const above: object[] = []
  let left = room

  function spend(text: string) {
    left -= text.length
    return text
  }
  function quote(text: string) {
    // Cut the text before escaping it, since a pasted file can hold megabytes.
    const fits = Math.max(8, Math.min(left, 60))
    return spend(
      text.length > fits
        ? JSON.stringify(text.slice(0, fits)).slice(0, -1) + '…"'
        : JSON.stringify(text),
    )
  }
  function list(items: Iterable<unknown>, size: number, write: (item: never) => string) {
    const parts: string[] = []
    for (const item of items) {
      if (left <= 0 || parts.length === 20) {
        parts.push(`${size - parts.length} more`)
        break
      }
      parts.push(write(item as never))
    }
    return parts.join(", ")
  }
  function field(owner: object, key: string) {
    const { value, get, set } = Object.getOwnPropertyDescriptor(owner, key) ?? {}
    return get || set ? "(getter)" : mask.hides?.(key) ? "(hidden)" : write(value)
  }
  function object(value: object): string {
    const name = (Object.getPrototypeOf(value) as object | null)?.constructor?.name
    const label = plain(value) || !name ? "" : name + " "
    if (value instanceof Error) return spend(`${value.name}: ${value.message.slice(0, 200)}`)
    if (value instanceof Date)
      return spend(Number.isNaN(+value) ? "Invalid Date" : value.toISOString())
    if (value instanceof RegExp || value instanceof URL) return spend(String(value))
    if (value instanceof Map)
      return `Map(${value.size}) { ${list(value, value.size, ([key, item]: [unknown, unknown]) => `${write(key)} => ${write(item)}`)} }`
    if (value instanceof Set)
      return `Set(${value.size}) { ${list(value, value.size, write as never)} }`
    if (ArrayBuffer.isView(value)) return spend(`${name}(${value.byteLength} bytes)`)
    if (Array.isArray(value))
      return value.length
        ? `[${list(value.keys(), value.length, (i: number) => field(value, String(i)))}]`
        : "[]"
    const keys = Object.keys(value)
    if (!keys.length) return label + "{}"
    return `${label}{ ${list(keys, keys.length, (key: string) => spend(/^[\w$]+$/.test(key) ? key : quote(key)) + ": " + field(value, key))} }`
  }
  function write(value: unknown): string {
    if (typeof value === "string") return quote(value)
    if (typeof value === "bigint") return spend(value + "n")
    if (typeof value === "function") return spend(`(function ${value.name})`.replace(" )", ")"))
    if (typeof value !== "object" || value === null) return spend(String(value))
    if (above.includes(value)) return "(circular)"
    if (above.length === 4) return "…"
    above.push(value)
    try {
      return object(value)
    } catch {
      // A revoked proxy or a hostile getter must not stop the explanation.
      return "(unreadable)"
    } finally {
      above.pop()
    }
  }
  return write(value)
}

/** Write a duration with the precision that a reader needs. */
export function span(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${Number((ms / 1000).toFixed(1))} s`
  const minutes = Math.floor(ms / 60_000)
  const both = (whole: string, rest: number, unit: string) =>
    rest ? `${whole} ${rest} ${unit}` : whole
  if (minutes < 60) return both(`${minutes} min`, Math.floor((ms % 60_000) / 1000), "s")
  return both(`${Math.floor(minutes / 60)} h`, minutes % 60, "min")
}

/** The names closest to a mistyped one. */
export function near(name: string, names: Iterable<string>) {
  let best: string | undefined
  let least = Math.max(1, Math.floor(name.length / 3)) + 1
  for (const other of names) {
    const cost = distance(name.toLowerCase(), other.toLowerCase())
    if (cost < least) [best, least] = [other, cost]
  }
  return best
}

function distance(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 3) return Infinity
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++)
      next.push(
        Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)),
      )
    row = next
  }
  return row.at(-1)!
}

/** Align every column but the last one. A long cell pushes its own line only. */
export function table(rows: readonly (readonly string[])[]) {
  const width = (column: number) =>
    Math.min(36, Math.max(...rows.map((row) => row[column]?.length ?? 0)))
  const line = (row: readonly string[]) =>
    row.map((cell, i) => (i < row.length - 1 ? cell.padEnd(width(i)) : cell)).join("  ")
  return rows.map((row) => `  ${line(row)}`.trimEnd()).join("\n")
}
