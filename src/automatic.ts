import type { Batch } from "./edge.js"
import type { Result } from "./graph.js"
import type { Accepted, Receipt, Snapshot } from "./model.js"

export type Success = Accepted<Snapshot, unknown> & Batch<unknown>
type Test = {
  test: (data: unknown) => boolean
  run: (state: Snapshot, payload?: unknown) => Result
  event: string
}
export type Flow = {
  readonly inferred: Set<string>
  /** What `internals` keeps. */
  internal?: ReadonlySet<string>
  mount?: typeof import("./mount.js").mount
  tasks?: Map<string, string[]>
  open?: (
    routes: readonly import("./graph.js").Target[],
    options: { from: string; receipt: Receipt },
  ) => import("./send.js").Call | undefined
  children?: Map<string, ReadonlySet<string>>
  rules?: Map<string, Test[]>
  start?: (state: Snapshot) => Snapshot
  finish?: (state: Snapshot, step: Result) => Result
  record?: ((from: Snapshot, step: Result) => Result) | undefined
  /** Put regions around the other hooks, once every declaration has installed its own. */
  wrap?: () => void
}
