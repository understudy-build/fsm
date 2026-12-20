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
export type SlotView<A = unknown> = {
  readonly member: { readonly name: string }
  readonly id?: Key | undefined
  readonly child: { readonly active?: A | undefined; readonly saved?: Node | undefined }
}
export type BranchMap<A = unknown> = ReadonlyMap<unknown, ReadonlyMap<unknown, SlotView<A>>>
export type Branch = {
  readonly views: ReturnType<typeof views>
  readonly branches: () => BranchMap<{ readonly ref: Live }> | undefined
  readonly busy: () => boolean
  readonly hooks: Set<() => void>
}
export type Handles = { readonly [tree]?: Branch } & Record<
  string,
  Live | ReadonlyMap<Key, Live> | undefined
>
export type Live = { get: () => Tagged; children: Handles }
export type SnapshotTarget =
  | Live
  | { readonly state: Tagged; readonly [tree]?: BranchMap<SnapshotTarget> }

export function encodeKey(id: Key): string {
  if (typeof id === "string") return "s:" + id
  if (typeof id === "bigint") return "b:" + String(id)
  return "n:" + (Object.is(id, -0) ? "0" : String(id))
}

export function captureBranches<A>(
  branches: BranchMap<A> | undefined,
  read: (active: A) => Node,
): Node["children"] {
  const result: Record<string, Node | Record<string, Node>> = Object.create(null)
  if (!branches) return result
  for (const family of branches.values()) {
    for (const {
      member,
      id,
      child: { active, saved },
    } of family.values()) {
      const node = active ? read(active) : saved
      if (!node) continue
      if (id === undefined) result[member.name] = node
      else {
        const map = (result[member.name] ??= Object.create(null)) as Record<string, Node>
        map[encodeKey(id)] = node
      }
    }
  }
  return result
}

// Snapshot before aborting any child or awaiting any validator.
export function capture(target: SnapshotTarget): Node {
  if ("get" in target)
    return {
      state: target.get(),
      children: captureBranches(target.children[tree]?.branches(), (active) => capture(active.ref)),
    }
  return { state: target.state, children: captureBranches(target[tree], capture) }
}
