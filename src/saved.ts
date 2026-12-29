import { idOf } from "./id.js"
import { capture, type Jobs, type Saved, type SnapshotTarget, type Working } from "./tree.js"
import { dueOf } from "./work.js"

function read({ clock, each }: Working): Jobs {
  const saved: Record<string, Saved> = Object.create(null)
  each((run, prefix = "") => {
    const { plan, done } = run
    const name = prefix + plan.name
    if (done) saved[name] = { done }
    // A receipt or connection belongs to this process.
    else if (plan.kind === "task" && !plan.release) saved[name] = { id: idOf(run) }
    else if (plan.kind === "timer") saved[name] = { due: dueOf(run, clock) }
  })
  return saved
}

/** A position with the work it runs. Only what saves an actor loads this. */
export function save(target: SnapshotTarget) {
  return capture(target, read)
}
