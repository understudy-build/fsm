import type { Recorded, Recording } from "./inspect.js"
import { placeOf, type Entry, type Log } from "./journal.js"
import { show } from "./show.js"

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
  const path = placeOf(source)
  return {
    at: entry.at - since,
    ...(path.length && { in: path }),
    status: kind === "step" ? (entry.status as Recorded["status"]) : statuses[kind],
    ...(event && { event }),
    state: to.state,
    ...(to.data !== undefined && { data: to.data }),
    ...(reason !== undefined && { reason }),
    ...("cause" in entry && {
      error: typeof cause === "string" ? cause : show(cause),
    }),
  }
}

/** The history of an actor as `reproduce` takes it, up to and with one of its steps. */
export function tape({ segments, dropped }: Log, until?: Entry): Required<Recording> {
  const [{ start, at, subscribed, actors }] = segments as [Log["segments"][0]]
  const all = segments.flatMap(({ entries }) => entries)
  const past = until ? all.slice(0, all.indexOf(until) + 1) : all
  // The start already tells the first state.
  const steps = past.filter(({ kind, source }) => kind !== "start" || source.above)
  return {
    version: 1,
    since: at,
    start,
    subscribed,
    actors,
    steps: steps.map((entry) => recorded(entry, at)),
    dropped,
  }
}
