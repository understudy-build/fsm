import type { Recorded, Recording } from "./inspect.js"
import type { Entry, Log, Scope } from "./journal.js"
import { show } from "./show.js"
import { encodeKey, isNode, type Node, type Saved } from "./tree.js"

const statuses = {
  start: "started",
  late: "late",
  error: "failed",
  pause: "paused",
  resume: "resumed",
  stop: "stopped",
} as const

function recorded(entry: Entry, since: number): Recorded {
  const { kind, source, event, reason, cause, from, to = from } = entry
  const path: [string, string?][] = []
  for (let scope: Scope | undefined = source; scope?.above; scope = scope.above)
    path.unshift(scope.id === undefined ? [scope.name!] : [scope.name!, encodeKey(scope.id)])
  return {
    at: entry.at - since,
    ...(path.length && { in: path }),
    status: kind === "step" ? (entry.status as Recorded["status"]) : statuses[kind],
    ...(event && { event }),
    state: to.state,
    ...(to.data !== undefined && { data: to.data }),
    ...(reason !== undefined && { reason }),
    ...(cause !== undefined && {
      error: typeof cause === "string" ? cause : show(cause),
    }),
  }
}

/** A recording has its own clock, which starts at zero, and answers its tasks itself. */
function rebase({ work, ...node }: Node, since: number): Node {
  const saved: Record<string, Saved> = {}
  for (const [name, { due, done }] of Object.entries(work ?? {}))
    if (done) saved[name] = { done }
    else if (due !== undefined) saved[name] = { due: due - since }
  const children: Record<string, Node | Record<string, Node>> = {}
  for (const [name, child] of Object.entries(node.children))
    if (isNode(child)) children[name] = rebase(child, since)
    else {
      const items = Object.entries(child).map(([key, item]) => [key, rebase(item, since)] as const)
      children[name] = Object.fromEntries(items)
    }
  return { ...node, ...(Object.keys(saved).length > 0 && { work: saved }), children }
}

/** The history of an actor as `reproduce` takes it, up to and with one of its steps. */
export function tape({ segments, dropped }: Log, until?: Entry): Recording {
  const [{ start, at }] = segments as [Log["segments"][0]]
  const all = segments.flatMap(({ entries }) => entries)
  const past = until ? all.slice(0, all.indexOf(until) + 1) : all
  // The start already tells the first state.
  const steps = past.filter(({ kind, source }) => kind !== "start" || source.above)
  return {
    version: 1,
    start: rebase(start, at),
    steps: steps.map((entry) => recorded(entry, at)),
    dropped,
  }
}
