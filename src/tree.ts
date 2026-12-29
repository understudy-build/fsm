import type { Key } from "./actor.js"
import type { Run } from "./lifetime.js"
import { snapshot, type Path, type Snapshot } from "./model.js"
import type { views } from "./view.js"
import type { Clock } from "./work.js"

/** What a saved run needs to carry on. Resources and watches start again, so they save nothing. */
export type Saved =
  /** A task that has not replied starts again under this ID. */
  | { readonly id: string; readonly due?: never; readonly done?: never }
  /** When a timer fires, on the clock of the actor. */
  | { readonly due: number; readonly id?: never; readonly done?: never }
  /** It has replied, so it does not run again during this visit. */
  | { readonly done: true; readonly id?: never; readonly due?: never }
/** By name. The work of a region follows the name of that region and a dot. */
export type Jobs = Readonly<Record<string, Saved>>

export type Node = Snapshot & {
  readonly work?: Jobs
  readonly completion?: "pending" | "refused"
  readonly children: Readonly<Record<string, Node | Readonly<Record<string, Node>>>>
}

// Only the tree codec can produce a checked position for a particular model.
declare const rows: unique symbol
export type Position<S extends Snapshot, T> = Node & S & { readonly [rows]: T }

// The session owns positions across worker restarts. Keep them out of public child lookups.
export const tree = Symbol("tree")
export const jobs = Symbol("jobs")
/** The work of a session, for a save to read. The scheduler knows nothing of how it is written. */
export type Working = {
  readonly clock: Clock | undefined
  /** These run when work starts without a step. */
  readonly hooks: Set<() => void>
  /** Whether anyone observes the actor. Its selected work starts within the same turn. */
  readonly active: () => boolean
  /** Visit the runs. The prefix is the region of a run, followed by a dot. */
  readonly each: (visit: (run: Run, prefix?: string) => void) => void
  /** Carry on from a save, before anything starts. */
  readonly adopt: (entry: Path & Snapshot, saved: Jobs) => void
}
export type SlotView<A = unknown> = {
  readonly member: { readonly name: string }
  readonly id?: Key | undefined
  readonly child: { readonly active?: A | undefined; readonly saved?: Node | undefined }
}
export type BranchMap<A = unknown> = ReadonlyMap<unknown, ReadonlyMap<unknown, SlotView<A>>>
export type Branch = {
  readonly clock: Clock | undefined
  readonly views: ReturnType<typeof views>
  readonly branches: () => BranchMap<{ readonly ref: Live }> | undefined
  readonly busy: () => boolean
  readonly hooks: Set<() => void>
}
export type Handles = { readonly [tree]?: Branch; readonly [jobs]?: Working } & Record<
  string,
  Live | ReadonlyMap<Key, Live> | undefined
>
export type Live = { get: () => Snapshot; children: Handles }
/** A pure position, which has no session. */
type Placed = Snapshot & { readonly [tree]?: BranchMap<Placed>; readonly [jobs]?: Jobs }
export type SnapshotTarget = Live | Placed

/** A name holds one child, or a record of children by key. */
export function isNode(child: Node["children"][string]): child is Node {
  return typeof child.state === "string"
}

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

/**
 * Snapshot before aborting any child or awaiting any validator. Without `read`, the work of a live
 * actor stays out, so that all of it starts again.
 */
export function capture(target: SnapshotTarget, read?: (working: Working) => Jobs): Node {
  const live = "get" in target ? target : undefined
  const { [tree]: branch, [jobs]: working } = live?.children ?? {}
  const work = live ? working && read?.(working) : (target as Placed)[jobs]
  return {
    ...(live ? live.get() : snapshot(target as Placed)),
    ...(work && Object.keys(work).length > 0 && { work }),
    children: live
      ? captureBranches(branch?.branches(), ({ ref }) => capture(ref, read))
      : captureBranches((target as Placed)[tree], (child) => capture(child)),
  }
}
