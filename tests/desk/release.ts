// A broken release must not strand later owners or hide its own error.
export function release(steps: readonly (() => void)[]) {
  const failures: unknown[] = []
  for (const step of steps) {
    try {
      step()
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length) throw new AggregateError(failures, "Desk cleanup failed")
}
