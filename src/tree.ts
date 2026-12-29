import type { Key } from "./actor.js"
import type { Run } from "./lifetime.js"
import { snapshot, type Path, type Snapshot } from "./model.js"
import { notes } from "./note.js"
import type { Moves } from "./parallel.js"
import type { views } from "./view.js"
import type { Clock } from "./work.js"

/** What a saved run needs to carry on. Resources and watches start again, so they save nothing. */
export type Saved = { readonly name: string } & (
  | /** A task that has not replied starts again under this ID. */ {
      readonly id: string
      readonly due?: never
      readonly done?: never
    }
  | /** When a timer fires, on the clock of the actor. */ {
      readonly due: number
      readonly id?: never
      readonly done?: never
    }
  | /** It has replied, so it does not run again during this visit. */ {
      readonly done: true
      readonly id?: never
      readonly due?: never
    }
)
/** The running work of one machine, in the order in which it started, and that of its regions. */
export type Held = {
  readonly work?: readonly Saved[]
  readonly regions?: Readonly<Record<string, Held>>
}
const any = (held: object) => Object.keys(held).length > 0
/** Leave out what is empty, so that a save without work looks like one from before. */
export function hold({ work, regions }: Required<Held>): Held {
  return { ...(any(work) && { work }), ...(any(regions) && { regions }) }
}

export type Node = Snapshot &
  Held & {
    /** Why the parent has not taken the result of a finished child. One that threw on it `failed`. */
    readonly completion?: "pending" | "refused" | "failed"
    readonly children: Readonly<Record<string, Node | Readonly<Record<string, Node>>>>
  }

// Only the tree codec can produce a checked position for a particular model.
declare const rows: unique symbol
export type Position<S extends Snapshot, T> = Node & S & { readonly [rows]: T }

// The session owns positions across worker restarts. Keep them out of public child lookups.
export const tree = Symbol("tree")
/**
 * How each region moved in a step of its parent. Every decision belongs to one step, so a second preview
 * from the same data is independent.
 */
export const decided = /* @__PURE__ */ notes<object, Moves>()
/** The data that these moves made, where no other region changed. A rule can keep the moves and replace it. */
export const landed = /* @__PURE__ */ notes<Moves, object>()

export const jobs = Symbol("jobs")
/** The work of a session, for a save to read. The scheduler knows nothing of how it is written. */
export type Working = {
  readonly clock: Clock | undefined
  /** These run when work starts without a step. Few actors are saved, so the first hook makes the set. */
  hooks?: Set<() => void>
  /** Whether anyone observes the actor. Its selected work starts within the same turn. */
  readonly active: () => boolean
  readonly each: (visit: (run: Run) => void) => void
  /** The regions that run now, by name. */
  readonly regions?: () => Iterable<readonly [string, Working]>
  /** Carry on from a save, before anything starts. Automatic rules can move on from it at once. */
  readonly adopt: (
    saved: Held & Snapshot,
    step: Path & Snapshot & { readonly kind?: string },
  ) => void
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
  /**
   * Whether children are starting now, or still have to start or hand over a result. Once settled,
   * a child that is missing failed.
   */
  readonly phase: () => "starting" | "waiting" | "settled"
  hooks?: Set<() => void>
}
export type Handles = { readonly [tree]?: Branch; readonly [jobs]?: Working } & Record<
  string,
  Live | ReadonlyMap<Key, Live> | undefined
>
export type Live = { get: () => Snapshot; children: Handles }
/** A pure position, which has no session. */
type Placed = Snapshot & { readonly [tree]?: BranchMap<Placed>; readonly [jobs]?: Held }
export type SnapshotTarget = Live | Placed

export function hook(source: Pick<Branch, "hooks">, tell: () => void) {
  ;(source.hooks ??= new Set()).add(tell)
}

/** Whether a child finishes in this state, so that its parent takes the result. */
export function terminal(member: { readonly done: object }, { state }: Snapshot) {
  return Object.hasOwn(member.done, state)
}

export function encodeKey(id: Key): string {
  if (typeof id === "string") return "s:" + id
  if (typeof id === "bigint") return "b:" + String(id)
  return "n:" + (Object.is(id, -0) ? "0" : String(id))
}

function captureBranches<A>(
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
export function capture(target: SnapshotTarget, read?: (working: Working) => Held): Node {
  const live = "get" in target ? target : undefined
  const { [tree]: branch, [jobs]: working } = live?.children ?? {}
  return {
    ...(live ? live.get() : snapshot(target as Placed)),
    ...(live ? working && read?.(working) : (target as Placed)[jobs]),
    children: live
      ? captureBranches(branch?.branches(), ({ ref }) => capture(ref, read))
      : captureBranches((target as Placed)[tree], (child) => capture(child)),
  }
}
