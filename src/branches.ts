import type { ChildPlan, Plan } from "./activity.js"
import type { Key } from "./actor.js"
import type { Path, Snapshot } from "./model.js"
import { select, type Runs } from "./select.js"
import { encodeKey, type Node } from "./tree.js"

export type Member = ChildPlan["members"][number]

// A slot belongs to one visit. A retained slot keeps its identity across updates,
// even when its child has finished or the parent has paused.
export type Slot<T> = {
  /** The member itself, or the key of a keyed child. */
  readonly key: Member | Key
  readonly member: Member
  readonly id: Key | undefined
  child: { active: T; saved?: never } | { saved: Node | undefined; active?: never }
}
export type Branches<T> = Runs<ChildPlan, Slot<T>>
type Family<T> = ReadonlyMap<unknown, Slot<T>>

/** Compute the entire selection before retiring any live child. */
export function choose<T>(
  plans: readonly ChildPlan[],
  options: {
    step: Path & Snapshot & { kind?: string }
    previous?: Branches<T> | undefined
    restore?: Node["children"] | undefined
  },
): Branches<T> {
  const { step, previous, restore } = options
  return select<ChildPlan, Slot<T>>(
    plans,
    { step, previous, restored: !!restore },
    (plan, item, kept) => {
      const key = item as Member | Key
      const member = typeof key === "object" ? key : plan.members[0]!
      const id = typeof key === "object" ? undefined : key
      const saved =
        kept && restore && Object.hasOwn(restore, member.name) ? restore[member.name] : undefined
      return {
        key,
        member,
        id,
        child: {
          saved:
            id === undefined
              ? (saved as Node | undefined)
              : (saved as Record<string, Node> | undefined)?.[encodeKey(id)],
        },
      }
    },
  )
}

export function terminal(member: Member, { state }: Snapshot) {
  return Object.hasOwn(member.done, state)
}

// Start one child at a time. If it delivers mail, the parent gets the next
// decision before a later sibling can start or produce an output.
export function start<T>(
  branches: Branches<T>,
  {
    plans,
    ready,
    launch,
    work,
  }: {
    plans: readonly Plan[]
    ready: () => boolean
    launch: (slot: Slot<T>, plan: ChildPlan) => void
    work?: (index: number) => void
  },
) {
  let index = 0
  for (const plan of plans) {
    if (!ready()) return
    if (plan.kind !== "child") {
      work?.(index++)
      continue
    }
    const family = branches.get(plan)
    if (!family) continue
    for (const slot of family.values()) {
      const { active, saved } = slot.child
      if (active || (saved && terminal(slot.member, saved))) continue
      launch(slot, plan)
      if (!ready()) return
    }
  }
}

// Completed members remain in the family until their owner or key leaves.
// A join emits exactly once, when its last member reaches an exit.
export function complete<T>(
  slot: Slot<T>,
  {
    family,
    plan,
    state,
  }: {
    family: Family<T>
    plan: ChildPlan
    state: Snapshot
  },
) {
  const result = { ...state, children: {} }
  slot.child = { saved: result }
  const results: Record<string, Node> = Object.create(null)
  if (slot.id !== undefined) results[slot.member.name] = result
  else
    for (const {
      member,
      child: { saved },
    } of family.values()) {
      if (!saved || !terminal(member, saved)) return
      results[member.name] = saved
    }
  return plan.finish(results, slot.id)
}
