import type { Definition, Fallbacks, InvalidRows, StateRow } from "./author.js"
import type { Local } from "./activity.js"
import type { Group, Compound } from "./hierarchy.js"
import { membership, invalid } from "./model.js"
import { checkRow, compound } from "./graph.js"
import { hierarchy } from "./scope.js"

type Fields<R> =
  R extends Compound<string, infer T, unknown>
    ? Fields<T[keyof T]>
    : R extends StateRow<infer S, unknown>
      ? S
      : {}
type Parent<T> = Local<Fields<T[keyof T]> & { readonly _tag: string }>

/** Share fallback events and a lifetime across leaves. A local handler always wins. */
export function group<const T extends Definition, const C extends Fallbacks<T> = {}>(
  states: T & (keyof T & string extends never ? never : InvalidRows<NoInfer<T>>),
  common?: C,
): Group<T, C>
export function group(rows: Definition, common: Record<string, unknown> = {}): unknown {
  const tags = Object.keys(rows)
  if (!tags.length) invalid("A group needs at least one state")
  for (const value of Object.values<unknown>(common))
    if (
      value &&
      typeof value === "object" &&
      "kind" in value &&
      (value.kind === "task" || value.kind === "timer")
    )
      invalid("Shared work belongs in watch with the group's tags")
  const states = Object.fromEntries(
    Object.entries(rows).map(([name, row]) => {
      checkRow(row, name)
      return [name, { ...common, ...row }]
    }),
  )
  return { states, ...membership(tags) }
}

/** Attach a group as a named row. Its initial child can itself be a group. */
export function nest<const T extends Definition, const I extends keyof T & string>(
  initial: I & (keyof InvalidRows<NoInfer<T>> extends never ? unknown : never),
  states: T,
): <const C extends Parent<T> = {}>(common?: C) => Compound<I, T, C>
export function nest(initial: string, states: Definition): unknown {
  if (!Object.hasOwn(states, initial)) invalid("Unknown group initial state " + initial)
  return (common: object = {}) => ({ [compound]: hierarchy, initial, states, common })
}
