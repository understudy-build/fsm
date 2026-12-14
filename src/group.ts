import type { Definition, Fallbacks, InvalidRows } from "./author.js"

import type { Tagged } from "./model.js"

type Inherit<Row, Common> = Row & Omit<Common, keyof Row>
type Group<T, Common, K extends string = keyof T & string> = {
  readonly states: {
    [F in keyof T]: Inherit<T[F], Common>
  }
  readonly tags: readonly [K, ...K[]]
  readonly matches: <S extends Tagged>(state: S) => state is S & { readonly _tag: K }
}

/** Share fallback events and a lifetime across leaves. A local handler always wins. */
export function group<const T extends Definition, const C extends Fallbacks<T> = {}>(
  states: T & (keyof T & string extends never ? never : InvalidRows<NoInfer<T>>),
  common?: C,
): Group<T, C>
export function group(rows: Definition, common: object = {}) {
  const tags = Object.freeze(Object.keys(rows))
  if (!tags.length) throw new TypeError("A group needs at least one state")
  if (
    Object.values(common).some(
      (value) =>
        value &&
        typeof value === "object" &&
        "kind" in value &&
        (value.kind === "task" || value.kind === "timer"),
    )
  )
    throw new TypeError("Shared work belongs in watch with the group's tags")
  const states = Object.fromEntries(
    Object.entries(rows).map(([name, row]) => {
      function inherit(events: object) {
        if (!events || typeof events !== "object" || Array.isArray(events))
          throw new TypeError(`Expected an event table for "${name}"`)
        return { ...common, ...events }
      }
      return [name, inherit(row)]
    }),
  )
  return { states, tags, matches: (state: Tagged) => tags.includes(state._tag) }
}
