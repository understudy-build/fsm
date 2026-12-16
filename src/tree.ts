import type { Key } from "./actor.js"
import type { views } from "./view.js"
import type { Tagged } from "./model.js"

export type Node = {
  readonly completion?: "pending" | "refused"
  readonly state: Tagged
  readonly children: Readonly<Record<string, Node | Readonly<Record<string, Node>>>>
}

// Only the tree codec can produce a checked position for a particular model.
declare const rows: unique symbol
export type Position<S extends Tagged, T> = Node & { readonly state: S; readonly [rows]: T }

// The session owns positions across worker restarts. Keep them out of public child lookups.
export const tree = Symbol("tree")
export type Branch = {
  readonly views: ReturnType<typeof views>
  readonly capture: () => Node["children"]
}
export type Handles = { readonly [tree]?: Branch } & Record<
  string,
  Live | ReadonlyMap<Key, Live> | undefined
>
export type Live = { get: () => Tagged; children: Handles }

export function encodeKey(id: Key): string {
  if (typeof id === "string") return "s:" + id
  if (typeof id === "bigint") return "b:" + String(id)
  return "n:" + (Object.is(id, -0) ? "0" : String(id))
}

// Snapshot before aborting any child or awaiting any validator.
export function capture(app: Live): Node {
  return { state: app.get(), children: app.children[tree]?.capture() ?? {} }
}
