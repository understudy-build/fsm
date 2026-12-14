import type { views } from "./view.js"
import type { Tagged } from "./model.js"

export type Node = {
  readonly state: Tagged
  readonly children: Readonly<Record<string, Node>>
}

// Only the tree codec can produce a checked position for a particular model.
declare const rows: unique symbol
export type Position<S extends Tagged, T> = Node & { readonly state: S; readonly [rows]: T }

// The session owns positions across worker restarts. Keep them out of public child lookups.
export const tree = Symbol("tree")
export type Branch = {
  readonly views: ReturnType<typeof views>
  readonly saved: Record<string, Node & { pending?: true }>
  readonly release: (
    kind: "pause" | "stop" | "enter",
    stays: (keep: (tag: string) => boolean) => boolean,
  ) => void
}
export type Handles = { readonly [tree]?: Branch } & Record<string, Live | undefined>
export type Live = { get: () => Tagged; children: Handles }

// Snapshot before aborting any child or awaiting any validator.
export function capture(app: Live): Node {
  const children: Record<string, Node> = Object.assign(Object.create(null), app.children[tree]?.saved)
  for (const [name, child] of Object.entries(app.children)) if (child) children[name] = capture(child)
  return { state: app.get(), children }
}
