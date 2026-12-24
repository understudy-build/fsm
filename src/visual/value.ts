import { plain } from "../model.js"
import { mask, show } from "../show.js"
import { h, type Drawn } from "./dom.js"

/** Names whose values should not stay on a screen. */
const secret =
  /pass(word|code|phrase)|secret|token|credential|authorization|cookie|(api|private).?key|card.?number|cvc|cvv|iban|otp$/i
/** Leave the values of secret names out of everything that `write` says. */
export function veil<A>(write: () => A): A {
  mask.hides = (name) => secret.test(name)
  try {
    return write()
  } finally {
    mask.hides = undefined
  }
}

/** A value as JSON to start from, unless it would put a secret on the screen or is no JSON. */
export function sample(value: unknown): string | undefined {
  try {
    return JSON.stringify(value, (name, part: unknown) => {
      if (secret.test(name)) throw new Error("secret")
      return part
    })
  } catch {
    return undefined
  }
}

/** Which parts of a value a reader opened, by path. */
export type Folds = {
  readonly has: (path: string) => boolean
  readonly toggle: (path: string) => void
}
type Part = { readonly name: string; readonly read: () => unknown; readonly lazy?: true }
const page = 50

/**
 * A value as a list that opens part by part, so a large or circular one costs what is on screen.
 * Getters run and secrets show only when asked.
 */
export const tree = (value: unknown, folds: Folds): Drawn =>
  sizeOf(value) ? list(value, "", folds) : h("p", { class: "value" }, text(value))

function list(value: unknown, path: string, folds: Folds): Drawn {
  let shown = page
  while (folds.has(`${path} +${shown}`)) shown += page * 4
  const more = `${path} +${shown}`
  const rest = sizeOf(value) - shown
  return h("ul", { class: "tree" }, [
    ...partsOf(value, shown).map((part) => line(part, `${path}/${part.name}`, folds)),
    rest > 0 &&
      h("li", { "data-key": "more" }, [
        h("button", { type: "button", onclick: () => folds.toggle(more) }, `${rest} more`),
      ]),
  ])
}

function line({ name, read, lazy }: Part, path: string, folds: Folds): Drawn {
  const open = folds.has(path)
  const reveal = `${path} shown`
  const label = h("span", { class: "name" }, name + ": ")
  const ask = (word: string, title: string) =>
    h("li", { "data-key": path }, [
      label,
      h(
        "button",
        { type: "button", class: "ask", title, onclick: () => folds.toggle(reveal) },
        word,
      ),
    ])
  if (!folds.has(reveal)) {
    if (secret.test(name)) return ask("show hidden value", `${name} looks secret`)
    if (lazy) return ask("run getter", `Read ${name}, which runs code of the app`)
  }
  let value: unknown
  try {
    value = read()
  } catch (cause) {
    value = cause
  }
  const size = sizeOf(value)
  if (!size)
    return h("li", { "data-key": path }, [label, h("span", { class: "value" }, text(value))])
  return h("li", { "data-key": path }, [
    h(
      "button",
      {
        type: "button",
        class: "fold",
        "aria-expanded": String(open),
        onclick: () => folds.toggle(path),
      },
      [label, h("span", { class: "value" }, brief(value, size))],
    ),
    open && list(value, path, folds),
  ])
}

const text = (value: unknown) =>
  typeof value === "string" ? JSON.stringify(cut(value)) : show(value)
const cut = (value: string) =>
  value.length > 500 ? `${value.slice(0, 500)}… (${value.length} characters)` : value

function brief(value: unknown, size: number) {
  if (Array.isArray(value)) return `list of ${size}`
  if (value instanceof Map || value instanceof Set)
    return `${value instanceof Map ? "Map" : "Set"} of ${size}`
  if (value instanceof Error) return show(value)
  const name = (Object.getPrototypeOf(value) as object | null)?.constructor?.name
  return plain(value) || !name ? "{…}" : name
}

/** How many parts a value has. Dates, bytes and a revoked proxy have none to show. */
function sizeOf(value: unknown): number {
  if (
    typeof value !== "object" ||
    value === null ||
    value instanceof Date ||
    ArrayBuffer.isView(value)
  )
    return 0
  try {
    if (value instanceof Map || value instanceof Set) return value.size
    return Array.isArray(value) ? value.length : names(value).length
  } catch {
    return 0
  }
}
const names = (value: object) =>
  value instanceof Error ? ["message", "stack", ...Object.keys(value)] : Object.keys(value)

/** The first parts of a value, found without running its getters. */
function partsOf(value: unknown, limit: number): Part[] {
  const whole = value as object
  if (whole instanceof Map || whole instanceof Set) {
    const found: Part[] = []
    for (const [key, item] of whole.entries()) {
      if (found.length === limit) break
      const name = whole instanceof Map ? show(key, 30) : String(found.length)
      found.push({ name, read: () => item as unknown })
    }
    return found
  }
  const keys = Array.isArray(whole)
    ? Array.from({ length: Math.min(limit, whole.length) }, (_, i) => String(i))
    : names(whole).slice(0, limit)
  return keys.map((name): Part => {
    const { get, value: item } = Object.getOwnPropertyDescriptor(whole, name) ?? {}
    return get
      ? { name, read: () => (whole as Record<string, unknown>)[name], lazy: true }
      : { name, read: () => item as unknown }
  })
}
