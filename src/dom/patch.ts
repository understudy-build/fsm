import { rawBrowser } from "../model.js"
import { bind, reader, stage } from "./bind.js"
import { patchPlan } from "./trace.js"
import { Slot, transaction } from "./transaction.js"

declare const process: { env: { NODE_ENV?: string } }

type Plan<View> = {
  index: (value: View) => number
  select: ((value: View) => unknown)[]
  diff?: (from: number, to: number) => number[]
}

// The compiler shares the decision table, never the committed row or cells.
// Reading from a cell retains the normal disposal, batching and rollback rules.
export function patch<View>(read: () => View, plan: Plan<View>) {
  const cells: Slot<unknown>[] = []
  const slots: (() => unknown)[] = []
  let previous: number | undefined
  bind(read, (view) => {
    const next = plan.index(view)
    const changes =
      previous === undefined || previous < 0 || next < 0
        ? undefined
        : previous === next
          ? []
          : plan.diff?.(previous, next)
    const indices = changes ?? plan.select.map((_, i) => i)
    for (const index of indices) {
      const value = plan.select[index]!(view)
      if (previous === undefined) {
        const cell = new Slot(value)
        cells.push(cell)
        slots.push(reader(cell))
      } else stage(cells[index]!, value)
    }
    if (!rawBrowser && process.env.NODE_ENV !== "production") {
      const reason =
        previous === undefined
          ? "Initial mount"
          : changes
            ? undefined
            : previous < 0 || next < 0
              ? "State or action availability outside the compiled plan"
              : "Large control table requires a full synchronization"
      patchPlan(read, { slots, indices, reason })
    }
    transaction().writes.push(() => {
      previous = next
    })
  })
  return slots
}
