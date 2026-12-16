import { selectKeys, type ChildPlan, type Plan } from "./activity.js"
import type { Key } from "./actor.js"
import { trail, type Path, type Tagged } from "./model.js"
import { encodeKey, type Node } from "./tree.js"

export type Member = ChildPlan["members"][number]

// A slot belongs to one visit. A retained slot keeps its identity across updates,
// even when its child has finished or the parent has paused.
export type Slot<T> = {
  readonly member: Member
  readonly id: Key | undefined
  child: { active: T; saved?: never } | { saved: Node | undefined; active?: never }
}
type Family<T> = Map<Member | Key, Slot<T>>
export type Branches<T> = Map<ChildPlan, Family<T>>
type Entry<T> =
  | {
      step: Path & { state: Tagged; kind: "enter" | "stay" }
      previous?: Branches<T> | undefined
      restore?: never
    }
  | { step: Path & { state: Tagged }; restore: Node["children"]; previous?: never }

// Compute the entire selection before retiring any live child. Only a group
// visited throughout the automatic path can retain children across an entry.
export function select<T>(plans: readonly ChildPlan[], entry: Entry<T>): Branches<T> {
  const { step, previous, restore } = entry
  const { state } = step
  // A restore starts at the saved visit. Only automatic entries can have
  // replaced it before the first child starts.
  const path = step[trail]?.path
  const stay = restore ? !path?.some((edge) => edge.kind === "enter") : step.kind === "stay"
  const next: Branches<T> = new Map()
  for (const plan of plans) {
    if (!plan.from.has(state._tag) || (plan.when && !plan.when(state))) continue
    const keep = stay || (plan.keeps(state._tag) && !path?.some(({ from }) => !plan.keeps(from)))
    const prior = keep ? previous?.get(plan) : undefined
    const family: Family<T> = new Map()
    const keys = plan.keys ? selectKeys(plan.keys, state) : plan.members
    for (const key of keys) {
      let slot = prior?.get(key)
      if (!slot) {
        const member = typeof key === "object" ? key : plan.members[0]!
        const id = typeof key === "object" ? undefined : key
        const saved =
          keep && restore && Object.hasOwn(restore, member.name) ? restore[member.name] : undefined
        slot = {
          member,
          id,
          child: {
            saved:
              id === undefined
                ? (saved as Node | undefined)
                : (saved as Record<string, Node> | undefined)?.[encodeKey(id)],
          },
        }
      }
      family.set(key, slot)
    }
    next.set(plan, family)
  }
  return next
}

export function terminal(member: Member, state: Tagged) {
  return Object.hasOwn(member.done, state._tag)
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
      if (active || (saved && terminal(slot.member, saved.state))) continue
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
    state: Tagged
  },
) {
  const result = { state, children: {} }
  slot.child = { saved: result }
  const results: Record<string, Node> = Object.create(null)
  if (slot.id !== undefined) results[slot.member.name] = result
  else
    for (const {
      member,
      child: { saved },
    } of family.values()) {
      if (!saved || !terminal(member, saved.state)) return
      results[member.name] = saved
    }
  return plan.finish(results, slot.id)
}
