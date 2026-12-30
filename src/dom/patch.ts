import { rawBrowser } from "../model.js"
import { bind, reader, stage } from "./bind.js"
import { patchPlan } from "./trace.js"
import { Slot, transaction } from "./transaction.js"

declare const process: { env: { NODE_ENV?: string } }

type Plan<View> = {
  index?: (value: View) => number
  select: ((value: View) => unknown)[]
  diff?: (pair: number) => number[]
}

// The compiler shares the decision table, never the committed row or cells.
// Reading from a cell retains the normal disposal, batching and rollback rules.
export function patch<View>(read: () => View, plan: Plan<View>) {
  const cells: Slot<unknown>[] = []
  const slots: (() => unknown)[] = []
  const all = plan.select.map((_, i) => i)
  let previous: number | undefined
  bind(read, (view) => {
    const next = plan.index?.(view) ?? -1
    let changes: number[] | undefined
    if (previous !== undefined && previous >= 0 && next >= 0) {
      if (previous === next) changes = []
      else if (plan.diff) {
        const hi = Math.max(previous, next)
        changes = plan.diff((hi * (hi - 1)) / 2 + Math.min(previous, next))
      }
    }
    const indices = changes ?? all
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
            : plan.index && (previous < 0 || next < 0)
              ? "State or action availability outside the compiled plan"
              : "Ordered full synchronization"
      patchPlan(read, { slots, indices, reason })
    }
    transaction().writes.push(() => {
      previous = next
    })
  })
  return slots
}
