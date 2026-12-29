import type { ChildModel } from "./activity.js"
import { idOf } from "./id.js"
import type { Job } from "./lifetime.js"
import { plain, type Snapshot } from "./model.js"
import { capture, hold, type Held, type Saved, type SnapshotTarget, type Working } from "./tree.js"
import { now } from "./work.js"

/** A receipt or connection belongs to its process, so a resource or watch starts again. */
const resumes = (plan: Job) => plan.kind === "timer" || (plan.kind === "task" && !plan.release)

function read({ clock, each, active, regions: below }: Working): Held {
  const work: [name: string, saved: Saved, turn: number][] = []
  each((run) => {
    const { plan, key, done, turn = Infinity } = run
    // What nobody has observed yet has not begun, so it has nothing to carry on.
    const begun = active() || run.controller || run.id || run.due !== undefined || done
    if (!begun || !resumes(plan)) return
    if (done) work.push([plan.name, { done }, turn])
    else if (plan.kind !== "timer") work.push([plan.name, { id: idOf(run) }, turn])
    else {
      // A store saves a step before its timers start. They keep the time that it wrote down.
      const due = (run.due ??= plan.ms === undefined ? (key as number) : now(clock) + plan.ms)
      work.push([plan.name, { due }, turn])
    }
  })
  // Timers that are due together continue in the order in which they started.
  work.sort(([, , a], [, , b]) => a - b)
  const regions = Array.from(below?.() ?? [], ([name, working]) => [name, read(working)] as const)
  return hold({
    work: Object.fromEntries(work),
    regions: Object.fromEntries(regions.filter(([, held]) => held.work ?? held.regions)),
  })
}

/** A position with the work it runs. Only what saves an actor loads this. */
export function save(target: SnapshotTarget) {
  return capture(target, read)
}

/**
 * The saved work that this machine can carry on, or the field that is malformed. A release can
 * rename or replace work, which then starts like any other.
 */
export function resumable(
  saved: { readonly work?: unknown; readonly regions?: unknown },
  { model, at: { state, data } }: { model: ChildModel; at: Snapshot },
): Held | keyof Held {
  const plans = model.plans.filter((plan) => plan.from.has(state))
  const work: Record<string, Saved> = Object.create(null)
  const regions: Record<string, Held> = Object.create(null)
  if (saved.work !== undefined) {
    if (!plain(saved.work)) return "work"
    for (const [name, entry] of Object.entries(saved.work)) {
      if (!plain(entry) || Object.keys(entry).length !== 1) return "work"
      const { id, due, done } = entry as Saved
      const plan = plans.find((plan): plan is Job => !("members" in plan) && plan.name === name)
      const known = plan && resumes(plan) && plan.kind
      if (done === true) {
        if (known) work[name] = { done }
      } else if (typeof id === "string" && id) {
        if (known === "task") work[name] = { id }
      } else if (Number.isFinite(due)) {
        // A codec refuses to write a negative zero, though JSON can hold one.
        if (known === "timer") work[name] = { due: due! + 0 }
      } else return "work"
    }
  }
  if (saved.regions !== undefined) {
    if (!plain(saved.regions)) return "regions"
    const members = plans.flatMap((plan) => (plan.kind === "parallel" ? plan.members : []))
    for (const [name, entry] of Object.entries(saved.regions)) {
      if (!plain(entry)) return "regions"
      const member = members.find((member) => member.name === name)
      const at = (data as Record<string, Snapshot | undefined> | undefined)?.[name]
      if (!member || !at) continue
      const held = resumable(entry, { model: member.model, at })
      if (typeof held === "string") return "regions"
      if (held.work ?? held.regions) regions[name] = held
    }
  }
  return hold({ work, regions })
}
