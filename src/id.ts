import type { Run } from "./lifetime.js"

/** Services see it as `runId`. Most never read it, so the first reader makes it. */
export function idOf(run: Run): string {
  return (run.id ??= Date.now().toString(36) + Math.random().toString(36).slice(2))
}
