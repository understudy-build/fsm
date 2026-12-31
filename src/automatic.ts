import { reply, type Context, type Outcome, type Branch } from "./activity.js"
import { deliver, type Batch, type Late } from "./edge.js"
import { expand, type Result } from "./graph.js"
import {
  trail,
  type Accepted,
  type Edge,
  type Event,
  type Receipt,
  type Snapshot,
} from "./model.js"

export type Rule<C, S = never> = {
  readonly kind: "when"
  readonly test: (data: S) => boolean
  readonly next: C
}
type Success = Accepted<Snapshot, unknown> & Batch<unknown>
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

function settle(flow: Flow, step: Success): Success {
  let current: Success = step
  const seen = new Map<string, Snapshot>()
  const path: Edge<Snapshot, Event>[] = []
  for (;;) {
    const source = current
    let next: Success | undefined
    for (const rule of flow.rules!.get(source.state) ?? []) {
      if (!rule.test(source.data)) continue
      const result = rule.run(source)
      if (result.status !== "accepted") continue
      // Only a repeated state can cycle. Keep its first visit without data across later visits with data.
      const previous = seen.get(source.state)
      if (!previous || source.data === undefined) {
        if (previous && previous.data === undefined)
          throw new RangeError("Automatic transition cycle")
        seen.set(source.state, source)
      }
      if (path.length >= 1000) throw new RangeError("Automatic transition cycle or step limit")
      const recorded = flow.record?.(source, result) ?? result
      if (recorded.status !== "accepted") continue
      path.push({ from: source.state, event: rule.event, kind: recorded.kind, to: recorded.state })
      next = recorded
      break
    }
    if (!next) break
    const combined: Success & { starts?: Success["starts"] } = {
      ...next,
      kind: current.kind === "enter" ? "enter" : next.kind,
      outputs: [...current.outputs, ...next.outputs],
    }
    // A call belongs to the visit it was started in, which an automatic entry ends.
    if (next.kind === "stay" && current.starts)
      combined.starts = [...current.starts, ...(next.starts ?? [])]
    const send = current[deliver] ?? next[deliver]
    if (send) Object.defineProperty(combined, deliver, { value: send })
    current = combined
  }
  return path.length
    ? Object.defineProperty(current, trail, { value: { path, kind: step.kind } })
    : current
}

/** Try automatic rules in declaration order before publishing the next state. */
export function when<S, const C extends Branch<S, void>>(
  test: (data: S) => boolean,
  next: C,
): Rule<C, S>
export function when<T>(...late: Late): () => T
export function when(test: (data: unknown) => boolean, next: Outcome): unknown {
  return {
    kind: "when",
    test,
    next,
    [expand](context: Context) {
      const { flow, state, name } = context
      if (!flow.rules) {
        flow.rules = new Map()
        flow.start = (state) =>
          // A saved position is still in its state. Only a rule that leaves it enters another one.
          settle(flow, { status: "accepted", kind: "stay", ...state, outputs: [] })
        flow.finish = (from, step) => {
          const recorded = flow.record?.(from, step) ?? step
          return recorded.status === "accepted" ? settle(flow, recorded) : recorded
        }
      }
      const rules = flow.rules.get(state) ?? []
      flow.rules.set(state, rules)
      reply(
        {
          ...context,
          add(event, targets) {
            const run = context.add(
              event,
              targets.map((target) => ({ ...target, automatic: true })),
            )!
            rules.push({ event, test, run })
          },
        },
        { event: name + ".when", choice: next, owner: flow },
      )
    },
  }
}
