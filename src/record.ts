import { actorOf } from "./facts.js"
import type { Inbox } from "./inbox.js"
import { type Place, type Member, follow, descend, placed, forget } from "./journal.js"
import { type Event, type Snapshot, invalid } from "./model.js"
import type { Node, Handles } from "./nodes.js"
import { observers } from "./ref.js"
import { tape } from "./tape.js"

/** One thing that an actor did, as plain data. */
export type Recorded = {
  /** Milliseconds since the start of the recording. */
  readonly at: number
  /** The child that did it, from the root down. A keyed child adds its encoded key. */
  readonly in?: Place
  readonly status:
    | "started"
    | "accepted"
    | "refused"
    | "ignored"
    | "stale"
    | "cancelled"
    | "late"
    | "failed"
    | "paused"
    | "resumed"
    | "stopped"
  readonly event?: Event
  /** The state after the step. */
  readonly state: string
  readonly data?: unknown
  readonly reason?: unknown
  /** What a mapper, schema or guard threw. */
  readonly error?: string
}
/** What `reproduce` needs to run an actor again. It is plain JSON whenever the data and events are. */
export type Recording = {
  readonly version: 1
  /** What the clock of the actor said at the start. Steps count from there. */
  readonly since: number
  /** The position before the first step, as `restore` takes it. */
  readonly start: Node
  /** Whether the actor had a subscriber then. Work starts only with one. */
  readonly subscribed?: boolean
  /**
   * The actor and the children that were alive then, and whether the work of their state had begun. It
   * had not for one that an event moved during a pause.
   */
  readonly actors?: readonly Member[]
  readonly steps: readonly Recorded[]
  /** Older steps that the limit pushed out. */
  readonly dropped: number
}
export type Recorder = Recording & {
  /** Keep what was recorded and stop following the actor. */
  readonly stop: () => void
  readonly toJSON: () => Recording
}

/**
 * Remember what an actor and its children do, in any build, as data that `reproduce` can run again.
 * In development pass anything that `explain` takes: the past it knows is already in the recording.
 * A production build needs the actor itself, and starts from this moment.
 */
export function record(
  target: object,
  options: { /** Steps to keep at least. */ readonly limit?: number } = {},
): Recorder {
  const { limit = 1000 } = options
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError(`Invalid limit: ${limit}`)
  let scope = actorOf(target)?.log.root
  if (scope) scope.log.limit = Math.max(scope.log.limit, limit)
  else {
    const inboxOf = (live: object) => (live as { [observers]: Inbox })[observers]
    const { get, children } = target as { get?: () => Snapshot; children?: Handles }
    if (!get || !children || !(observers in target))
      invalid("Pass record an actor. Production builds cannot find it from a view")
    const inbox = inboxOf(target)
    scope = follow(children, { get, inbox, limit, found: true })
    descend(children, scope, inboxOf)
    placed(children)
  }
  const { log } = scope
  log.readers = (log.readers ?? 0) + 1
  let frozen: Required<Recording> | undefined
  function read(): Required<Recording> {
    if (frozen) return frozen
    return tape(log)
  }
  return {
    version: 1,
    get since() {
      return read().since
    },
    get start() {
      return read().start
    },
    get subscribed() {
      return read().subscribed
    },
    get actors() {
      return read().actors
    },
    get steps() {
      return read().steps
    },
    get dropped() {
      return read().dropped
    },
    // JSON drops the fields of an error, and a failed reply is often the reason to record.
    toJSON: () =>
      JSON.parse(
        JSON.stringify(read(), (_, value: unknown) =>
          value instanceof Error ? { ...value, name: value.name, message: value.message } : value,
        ),
      ) as Recording,
    stop() {
      if (frozen) return
      frozen = read()
      if (!--log.readers!) forget(log.root)
    },
  }
}
