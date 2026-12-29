import type { ChildModel } from "./activity.js"
import { idOf } from "./id.js"
import type { Job, Run } from "./lifetime.js"
import { plain, type Snapshot } from "./model.js"
import { capture, type Jobs, type Saved, type SnapshotTarget, type Working } from "./tree.js"
import { now } from "./work.js"

/** A receipt or connection belongs to its process, so a resource or watch starts again. */
const resumes = (plan: Job) => plan.kind === "timer" || (plan.kind === "task" && !plan.release)

function read({ clock, each, active }: Working): Jobs {
  const runs: { readonly name: string; readonly run: Run }[] = []
  each((run, prefix = "") => {
    // Work that nobody has observed yet has nothing to carry on.
    const begun = run.controller || run.id || run.due !== undefined || run.done
    if (resumes(run.plan) && (begun || active())) runs.push({ name: prefix + run.plan.name, run })
  })
  const saved: Record<string, Saved> = Object.create(null)
  for (const { name, run } of runs.sort((a, b) => (a.run.turn ?? 0) - (b.run.turn ?? 0))) {
    const { plan, key, done } = run
    if (done) saved[name] = { done }
    else if (plan.kind !== "timer") saved[name] = { id: idOf(run) }
    // Only its start decides when a timer fires, so a save leaves the run as it is.
    else
      saved[name] = {
        due: run.due ?? (plan.ms === undefined ? (key as number) : now(clock) + plan.ms),
      }
  }
  return saved
}

/** A position with the work it runs. Only what saves an actor loads this. */
export function save(target: SnapshotTarget) {
  return capture(target, read)
}

/** The plan behind a saved name, which starts with the regions that lead to it. */
function planOf(
  name: string,
  { model, at: { state, data } }: { model: ChildModel; at: Snapshot },
): Job | undefined {
  for (const plan of model.plans) {
    if (!plan.from.has(state)) continue
    if (plan.kind === "parallel") {
      for (const region of plan.members) {
        const prefix = region.name + "."
        const at = (data as Record<string, Snapshot>)[region.name]!
        const found =
          name.startsWith(prefix) && planOf(name.slice(prefix.length), { model: region.model, at })
        if (found) return found
      }
    } else if (plan.kind !== "child" && plan.name === name) return plan
  }
  return undefined
}

/**
 * The saved work that this machine can carry on, or undefined when it is malformed. A release can
 * rename or replace work, which then starts like any other.
 */
export function resumable(
  work: Record<string, unknown>,
  place: { model: ChildModel; at: Snapshot },
): Jobs | undefined {
  const known: Record<string, Saved> = Object.create(null)
  for (const [name, saved] of Object.entries(work)) {
    if (!plain(saved) || Object.keys(saved).length !== 1) return undefined
    const { id, due, done } = saved as Saved
    const plan = planOf(name, place)
    const timer = plan?.kind === "timer"
    if (done === true) {
      if (plan && resumes(plan)) known[name] = { done }
    } else if (typeof id === "string" && id) {
      if (plan && !timer && resumes(plan)) known[name] = { id }
    } else if (Number.isFinite(due)) {
      // A codec refuses to write a negative zero, though JSON can hold one.
      if (timer) known[name] = { due: due! + 0 }
    } else return undefined
  }
  return known
}
