import { reply, type Context, type Outcome, type Branch } from "./activity.js"
import { expand, type Result } from "./graph.js"
import { deliver, type Batch } from "./edge.js"
import { trail, type Accepted, type Tagged, type Edge } from "./model.js"

export type Rule<C, S = never> = {
  readonly kind: "when"
  readonly test: (state: S) => boolean
  readonly next: C
}
type Success = Accepted<Tagged, Tagged> & Batch<Tagged>
type Test = { test: (state: Tagged) => boolean; run: (state: Tagged) => Result; event: string }
export type Flow = {
  mount?: typeof import("./mount.js").mount
  tasks?: Map<string | null, string[]>
  workflows?: typeof import("./request.js").workflows
  open?: (route: import("./graph.js").Target) => import("./request.js").Call | undefined
  children?: Map<string, ReadonlySet<string>>
  rules?: Map<string, Test[]>
  start?: (state: Tagged) => Success
  finish?: (state: Tagged, step: Result) => Result
  record?: ((from: Tagged, step: Result) => Result) | undefined
}

function bare(state: Tagged, flow: Flow) {
  return (
    Object.getOwnPropertyNames(state).every(
      (key) => key === "_tag" || (flow.record && key === "_history"),
    ) && Object.getOwnPropertySymbols(state).length === 0
  )
}

function settle(flow: Flow, step: Success): Success {
  let current: Success = step
  const seen = new Map<string, Tagged>()
  const path: Edge<Tagged, Tagged>[] = []
  for (;;) {
    const source = current.state
    let next: Success | undefined
    for (const rule of flow.rules!.get(source._tag) ?? []) {
      if (!rule.test(source)) continue
      const result = rule.run(source)
      if (result._tag !== "accepted") continue
      // Only a repeated tag can cycle. Keep the first bare visit across later visits with data.
      const previous = seen.get(source._tag)
      if (!previous || bare(source, flow)) {
        if (previous && bare(previous, flow)) throw new RangeError("Automatic transition cycle")
        seen.set(source._tag, source)
      }
      if (path.length >= 1000) throw new RangeError("Automatic transition cycle or step limit")
      const recorded = flow.record?.(source, result) ?? result
      if (recorded._tag !== "accepted") continue
      path.push({ from: source._tag, event: rule.event, kind: recorded.kind, to: recorded.state._tag })
      next = recorded
      break
    }
    if (!next) break
    const combined: Success = {
      _tag: "accepted",
      state: next.state,
      kind: current.kind === "enter" ? "enter" : next.kind,
      outputs: [...current.outputs, ...next.outputs],
    }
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
  test: (state: S) => boolean,
  next: C,
): Rule<C, S>
export function when(test: (state: Tagged) => boolean, next: Outcome): unknown {
  return {
    kind: "when",
    test,
    next,
    [expand](context: Context) {
      const { flow, state, name, source } = context
      if (!flow.rules) {
        flow.rules = new Map()
        flow.start = (state) => settle(flow, { _tag: "accepted", kind: "enter", state, outputs: [] })
        flow.finish = (from, step) => {
          const recorded = flow.record?.(from, step) ?? step
          return recorded._tag === "accepted" ? settle(flow, recorded) : recorded
        }
      }
      const rules = flow.rules.get(state) ?? []
      flow.rules.set(state, rules)
      const event = name + ".when"
      reply(
        {
          ...context,
          add(tag, targets) {
            const run = context.route(
              tag,
              targets.map((target) => ({ ...target, automatic: true })),
            )
            rules.push({
              event,
              test: (state) => test(source?.(state) ?? state),
              run: (state) => run(state, { _tag: event }),
            })
          },
        },
        { event, choice: next, field: null, owner: flow },
      )
    },
  }
}
