import { describe } from "./describe.js"
import {
  ago,
  begin,
  capital,
  effects,
  entriesOf,
  forecast,
  goals,
  headline,
  jobs,
  actorOf,
  locate,
  names,
  outcome,
  outdated,
  pathOf,
  place,
  site,
  takes,
  tell,
  waits,
  type Line,
  wrote,
} from "./facts.js"
import {
  descend,
  entryOf,
  follow,
  forget,
  placed,
  running,
  teller,
  type Entry,
  type Member,
  type Place,
  type Scope,
} from "./journal.js"
import type { RuntimeModel } from "./machine.js"
import { invalid, runtime, toEvent, type Event, type Snapshot } from "./model.js"
import { observers, cursorOf } from "./ref.js"
import type { Waiters } from "./send.js"
import { show, table } from "./show.js"
import { tape } from "./tape.js"
import type { Handles, Live, Node } from "./tree.js"

type Row = readonly string[]

/**
 * Say what a machine does, or why an actor is where it is, in plain text. Pass whatever you hold: a
 * machine, an actor, a child, the view of a component, its `send`, the result of a send or a
 * simulation. Add an event to learn what it would do now, and why not. Without arguments, list the
 * actors in memory.
 *
 * Development builds remember recent events on their own. In production, start with `record`.
 */
export function explain(): string
export function explain(target: object): string
export function explain(target: object, event: string | Event, data?: unknown): string
export function explain(...args: [] | [object] | [object, string | Event, unknown?]): string {
  begin()
  if (!args.length) return overview()
  const [target, input, data] = args
  if (input !== undefined && typeof toEvent(input)?.type !== "string")
    return `The event is its name or { type, data }, and got ${show(input)}.`
  if (!target || (typeof target !== "object" && typeof target !== "function"))
    return `explain needs a machine, an actor, a view or the result of a send, and got ${show(target)}.`
  if (runtime in target)
    return describe(target as RuntimeModel, input === undefined ? undefined : toEvent(input).type)
  const sent = cursorOf(target)
  if (sent) {
    const entry = entryOf(sent)
    if (!entry) return forgotten(target as { status?: string })
    return input === undefined
      ? story(entry)
      : ask(entry.source, toEvent(input, data), args.length > 2)
  }
  const { scope, visit } = locate(target)
  if (!scope) return unknown(target, input === undefined ? undefined : toEvent(input, data))
  const old = visit && visit !== scope.visit ? outdated(scope, visit) + "\n\n" : ""
  if (input === undefined) return old + report(scope)
  return (
    (old && old + "From the current view:\n\n") + ask(scope, toEvent(input, data), args.length > 2)
  )
}

const ask = (scope: Scope, event: Event, given: boolean) =>
  `${headline(teller(scope))}\n\n${print(forecast(scope, event, given))}`

function print(lines: readonly Line[]) {
  const branches = ({ event, state, rows }: Exclude<Line, string>) =>
    `Branches of "${event}" in ${state}:\n` +
    table(rows.map(({ name, result }, i) => [`${i + 1}. ${name}`, result]))
  return lines.map((line) => (typeof line === "string" ? line : branches(line))).join("\n")
}

function forgotten({ status }: { status?: string }) {
  return `Nothing remembers this send${status ? `, whose status is ${show(status)}` : ""}. Production builds keep no history: call record(app) before it.`
}

/** Without a history, answer from the public handle alone. */
function unknown(target: object, event: Event | undefined) {
  const { get, view, can } = target as Partial<Live> & {
    view?: { send?: object }
    can?: (event: Event) => boolean
  }
  if (typeof (target as { status?: unknown }).status === "string")
    return "explain follows the result of a method of view.send. The result of attempt, or a copy of a step, does not lead back to its actor."
  const { state, send } = target as { state?: unknown; send?: object }
  if (typeof state === "string" && send)
    return `${place(target as Snapshot)}.\nTakes: ${names(Object.keys(send))}.\nProduction builds keep no history, and cannot find the actor of a view: call record(app).`
  if (typeof get !== "function")
    return "explain needs a machine, an actor, a child, a view, its send, or the result of a send."
  const lines = [place(get()) + "."]
  if (event && can)
    lines.push(
      `"${event.type}" would be ${can(event) ? "accepted" : "ignored, refused or dropped"} now.`,
    )
  else if (view?.send) lines.push(`Takes: ${names(Object.keys(view.send))}.`)
  lines.push("Production builds keep no history: call record(app) to start one.")
  return lines.join("\n")
}

function overview() {
  const found = running()
  if (!found.length)
    return "No actor is in memory. Production builds do not list theirs: pass the actor to explain."
  const rows = found.map((scope): Row => [headline(scope), site(scope)])
  return section(`${found.length} ${found.length === 1 ? "actor" : "actors"} in memory`, rows).join(
    "",
  )
}

function section(title: string, rows: readonly Row[]) {
  const shown = rows.length > 20 ? [...rows.slice(0, 19), [`${rows.length - 19} more`]] : rows
  return rows.length ? [`${title}\n${table(shown)}`] : []
}

function report(scope: Scope): string {
  const { over, model } = scope
  return [
    [headline(scope), waits(scope), ...(scope.above ? [] : [capital(site(scope))])]
      .filter(Boolean)
      .join("\n"),
    ...history(scope, entriesOf(scope), "History"),
    ...(model && !over ? work(scope) : []),
    ...(over === "stop" || !model ? [] : section("Takes", known(scope))),
    ...(model ? [] : ["Running work and destinations need a development build."]),
  ].join("\n\n")
}

function known(scope: Scope): Row[] {
  const rows = takes(scope).map((event): Row => [event, "→ " + goals(scope, event)])
  return rows.length ? rows : [["nothing", `no event leaves ${scope.read().state}`]]
}

/** What can still move the actor, and what declared work does not run. */
function work(scope: Scope): string[] {
  const all = jobs(scope)
  const rows = (live: boolean) =>
    all.flatMap((job): Row[] => (job.live === live ? [[job.name, job.says]] : []))
  return [...section("Waiting for", rows(true)), ...section("Not running", rows(false))]
}

const opens = ({ kind }: Entry) => kind === "start" || kind === "pause" || kind === "resume"
/** Keystrokes, a loop and what many keyed children do together each read as one. */
function similar(a: Entry, b: Entry) {
  if (a.kind !== b.kind) return false
  if (opens(a))
    return (
      a.source.id !== undefined &&
      a.source.name === b.source.name &&
      a.source.above === b.source.above
    )
  if (a.source !== b.source || !a.to || !b.to || a.event!.type !== b.event!.type) return false
  if (effects(a) !== effects(b) || a.to.state !== b.to.state || a.via !== b.via) return false
  return a.via === "stay"
    ? !a.rules && !b.rules && !effects(a)
    : a.from.state === a.to.state && Object.is(a.event!.data, b.event!.data)
}

function history(scope: Scope, entries: readonly Entry[], title: string) {
  const runs: Entry[][] = []
  for (const entry of entries) {
    const run = runs.at(-1)
    if (run && similar(run.at(-1)!, entry)) run.push(entry)
    else runs.push([entry])
  }
  // A few children are worth their names.
  const lines = runs.flatMap((run) =>
    opens(run[0]!) && run.length < 5 ? run.map((entry) => [entry]) : [run],
  )
  const shown = lines.slice(-12)
  const rows = shown.map((run): Row => {
    const entry = run.at(-1)!
    if (run.length > 1 && opens(entry))
      return [ago(scope, entry.at), `${entry.source.name} ×${run.length}`, outcome(entry)]
    const path = entry.source === scope ? "" : pathOf(entry.source)
    const what = entry.event ? wrote(entry.event) + (run.length > 1 ? ` ×${run.length}` : "") : "·"
    return [
      ago(scope, entry.at),
      path ? `${path}: ${what}` : what,
      outcome({ ...entry, from: run[0]!.from }),
    ]
  })
  const { dropped } = scope.log
  const forgot = dropped ? `, after ${dropped} steps that it forgot` : ""
  return section(
    shown.length < lines.length || forgot ? `${title}, last ${rows.length}${forgot}` : title,
    rows,
  )
}

/** One send, and what happened to the actor since. */
function story(entry: Entry): string {
  const { source, event, at } = entry
  const path = pathOf(source)
  const sent = `${path && path + ": "}${wrote(event!)}, ${ago(source, at)}`
  const all = entriesOf(source)
  const after = all.slice(all.indexOf(entry) + 1)
  return [
    `${sent}\n${print(tell(entry))}`,
    ...history(source, after, "Since then"),
    `Now ${headline(source)}`,
  ].join("\n\n")
}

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
    const waitersOf = (live: object): Waiters =>
      (live as { [observers]?: Waiters })[observers] ?? new Set()
    const { get, children } = target as { get?: () => Snapshot; children?: Handles }
    if (!get || !children || !(observers in target))
      invalid("Pass record an actor. Production builds cannot find it from a view")
    const waiters = waitersOf(target)
    scope = follow(children, { get, waiters, limit, found: true })
    descend(children, scope, waitersOf)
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
