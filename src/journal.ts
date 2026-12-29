import type { Plan } from "./activity.js"
import type { Key } from "./actor.js"
import type { Branches } from "./branches.js"
import type { Owner } from "./lifetime.js"
import type { RuntimeModel } from "./machine.js"
import { stopped, trail, type Edge, type Event, type Path, type Snapshot } from "./model.js"
import { save } from "./saved.js"
import type { Cursor, Moment, Waiter, Waiters } from "./send.js"
import { jobs, terminal, tree, type Handles, type Live, type Node } from "./tree.js"

// The runtime calls this module in development only, so a production bundle holds none of it.
// `record` calls it too, which gives a production actor the same memory from that moment on.

export type Work = Exclude<Plan, { members: unknown }>

/** One stay in a state. It ends when an event enters a state, even the same one. */
export type Visit = {
  readonly state: string
  readonly since: number
  until?: number | undefined
  /** The event that ended it. */
  by?: Entry
}
/**
 * One activation of a job, as the journal saw it. The scheduler keeps no start time, and does not mark
 * an acquired resource as spent, so neither fact can be read from there.
 */
export type Running = {
  readonly plan: Work
  readonly since: number
  /** When a timer fires. A restored one started before this process did. */
  readonly due?: number | undefined
  settled?: true
}
/** One thing that an actor did, with what it did to the work of the actor. */
export type Entry = {
  readonly at: number
  readonly source: Scope
  readonly kind: "start" | "step" | "late" | "error" | "pause" | "resume" | "stop"
  readonly from: Snapshot
  readonly event?: Event | undefined
  readonly status?: string | undefined
  /** The committed state, when the event was accepted. */
  readonly to?: Snapshot | undefined
  /** How the event itself moved the machine, before any automatic rule. */
  readonly via?: "enter" | "stay" | undefined
  readonly rules?: readonly Edge<Snapshot, Event>[] | undefined
  readonly reason?: unknown
  /** The visit that a stale send was read in. */
  readonly read?: Visit | undefined
  cause?: unknown
  readonly starts: string[]
  readonly stops: string[]
}
/** An actor, a child or a region, as far as its history goes. */
export type Scope = {
  readonly name?: string | undefined
  readonly id?: Key | undefined
  readonly above?: Scope | undefined
  /** A region moves with its parent, whose steps tell what happened to it. */
  readonly region?: true | undefined
  readonly model?: RuntimeModel | undefined
  readonly read: () => Snapshot
  readonly now: () => number
  readonly log: Log
  readonly running: Map<object, Running>
  /** The children that the state holds, finished ones included. */
  readonly branches: () => Branches<unknown> | undefined
  /** What the parent decides for a child. */
  readonly owner?: Partial<Owner> | undefined
  readonly below: Set<Scope>
  visit: Visit
  /** The state after the last step. */
  state: Snapshot
  last?: Entry
  /** Work that the step being committed has stopped, and the visits to regions that it has ended. */
  ending: string[]
  closing: Visit[]
  /** Why no work runs: nobody has subscribed yet, the last subscriber left, or the actor stopped. */
  over?: "wait" | "pause" | "stop" | undefined
  /** What to undo when a production recording stops. */
  readonly undo: (() => void)[]
}
type Segment = {
  readonly start: Node
  readonly at: number
  /** Whether the actor had no work running at the start, for lack of a subscriber. */
  readonly idle: boolean
  readonly entries: Entry[]
}
/** The history of an actor and everything below it, oldest first. */
export type Log = {
  /** The last segment is being written. The one before it keeps the recent past. */
  readonly segments: Segment[]
  readonly root: Scope
  readonly capture: () => Node
  readonly origin: string | undefined
  limit: number
  dropped: number
  turning?: boolean
}

const scopes = /* @__PURE__ */ new WeakMap<object, Scope>()
const reads = /* @__PURE__ */ new WeakMap<object, { scope: Scope; visit: Visit }>()
const told = /* @__PURE__ */ new WeakMap<Cursor, Entry>()
const owners = /* @__PURE__ */ new WeakMap<object, Pick<Scope, "name" | "id" | "above">>()
/** Actors that run now, for `explain()` without arguments. */
const roots = /* @__PURE__ */ new Set<WeakRef<Scope>>()

/** Called after each entry, while the step that wrote it may still start work. */
export const watchers = /* @__PURE__ */ new Set<() => void>()

export const scopeOf = (handles: object) => scopes.get(handles)
export const readOf = (send: object) => reads.get(send)
export const entryOf = (cursor: Cursor) => told.get(cursor)

/** Every root that is still in memory, stopped ones included. */
export function running(): Scope[] {
  const found: Scope[] = []
  for (const ref of roots) {
    const scope = ref.deref()
    if (scope) found.push(scope)
    else roots.delete(ref)
  }
  return found
}

/** Give another object, such as a simulation, the history of an actor. */
export function alias(target: object, handles: object) {
  const scope = scopes.get(handles)
  if (scope) scopes.set(target, scope)
}

/** An object that `explain` and `record` take in place of the actor. */
export function handle(scope: Scope): object {
  const made = {}
  scopes.set(made, scope)
  return made
}

/** Tell a session, by the owner it will receive, where it sits in the tree. */
export function adopt(
  owner: object,
  place: { handles: object; name: string; id?: Key | undefined },
) {
  owners.set(owner, { name: place.name, id: place.id, above: scopes.get(place.handles) })
}

const births = /* @__PURE__ */ new WeakMap<object, string>()
/** Remember where a machine was written. The engine formats the stack when it is read. */
export function born<A extends object>(model: A): A {
  births.set(model, new Error().stack ?? "")
  return model
}
export const birthOf = (model: object) => births.get(model)

let muted = false
/** Run a search over thousands of throwaway actors without their histories. */
export function mute<A>(search: () => A): A {
  const before = muted
  muted = true
  try {
    return search()
  } finally {
    muted = before
  }
}

type Source = {
  readonly model?: unknown
  readonly get: () => Snapshot
  readonly clock?: { readonly now?: number } | undefined
  readonly waiters?: Waiters | undefined
  readonly owner?: Partial<Owner> | undefined
  readonly origin?: boolean
  readonly limit?: number
  /** Whether the session already runs, as when `record` finds it. */
  readonly live?: boolean
}

/** Follow a session from its creation, or from now on when `record` calls. */
export function follow(handles: Handles, source: Source & { live: boolean }): Scope
export function follow(handles: Handles, source: Source): Scope | undefined
export function follow(handles: Handles, source: Source): Scope | undefined {
  if (muted) return undefined
  const { model, get, owner, waiters, limit = 100 } = source
  const clock = source.clock ?? (handles[jobs] ?? handles[tree])?.clock
  const place = owner && owners.get(owner)
  const now = place?.above?.now ?? (() => clock?.now ?? Date.now())
  const at = now()
  const state = get()
  const scope: Scope = {
    ...place,
    model: model as RuntimeModel | undefined,
    read: get,
    now,
    get log() {
      return log
    },
    running: new Map(),
    branches: () => handles[tree]?.branches() as Branches<unknown> | undefined,
    owner,
    below: new Set(),
    visit: { state: state.state, since: at },
    state,
    ending: [],
    closing: [],
    over: source.live ? undefined : "wait",
    undo: [() => scopes.delete(handles)],
  }
  const log: Log = place?.above?.log ?? {
    segments: [],
    root: scope,
    capture: () => save({ get, children: handles }),
    // The engine formats a stack when it is read, so an actor that nobody asks about stays cheap.
    origin: source.origin ? new Error().stack : undefined,
    limit,
    dropped: 0,
  }
  scopes.set(handles, scope)
  if (scope.above) {
    scope.above.below.add(scope)
    if (!source.live) teller(scope.above).last?.starts.push(title(scope.above, label(scope)))
  } else log.segments.push({ start: log.capture(), at, idle: !source.live, entries: [] })
  if (source.origin) {
    roots.add(new WeakRef(scope))
    // A page can create actors for hours before anyone asks for them.
    if (roots.size % 100 === 0) running()
  }
  if (!source.live) write(scope, { kind: "start" })
  if (waiters) {
    // A child of a paused parent stays paused, whoever subscribes to it.
    waiters.resumed = () => {
      if (waiters.running!()) resumed(scope)
    }
    waiters.failed = (cause, last) => failed(scope, { cause, last })
    const visit: Waiter = (step, moment) => note(scope, step, moment)
    waiters.add(visit)
    scope.undo.push(() => {
      waiters.delete(visit)
      delete waiters.resumed
      delete waiters.failed
    })
  }
  return scope
}

/** Let go of an actor and everything below it, so that its past can leave memory before it does. */
export function forget({ undo, below }: Scope) {
  for (const step of undo) step()
  for (const child of below) forget(child)
}

/** A session that restores children knows their position once its work exists. */
export function placed(handles: object) {
  const scope = scopes.get(handles)
  if (!scope || scope.above) return
  const { segments, capture } = scope.log
  segments[0] = { ...segments[0]!, start: capture() }
}

/** The first subscriber arrived. A component can also subscribe again after it stopped. */
function resumed(scope: Scope) {
  if (!scope.over) return
  const { segments } = scope.log
  // The children of a paused actor can have taken events, which only the log tells.
  const { over, last } = scope
  const fresh =
    over === "wait" && last?.kind === "start" && segments.at(-1)!.entries.at(-1) === last
  scope.over = undefined
  scope.visit.until = undefined
  if (!fresh) write(scope, { kind: "resume" })
  // Nothing happened before the first subscriber, so the timers of a recording count from here.
  else if (!scope.above) {
    segments[0] = { ...segments[0]!, at: scope.now(), idle: false }
  }
}

/** Follow a region. Its moves are part of the parent's steps. */
export function region(handles: object, { parent, name, model, get }: RegionSource) {
  const above = scopes.get(parent)
  if (!above) return
  const { now, log } = above
  const scope: Scope = {
    name,
    above,
    region: true,
    model: model as RuntimeModel,
    read: get,
    now,
    log,
    running: new Map(),
    // A region has no children of its own.
    branches: () => undefined,
    below: new Set(),
    visit: { state: "", since: now() },
    state: { state: "" },
    over: "wait",
    ending: [],
    closing: [],
    undo: [],
  }
  above.below.add(scope)
  scopes.set(handles, scope)
}
type RegionSource = { parent: object; name: string; model: unknown; get: () => Snapshot }

/** A region opened with the state of its parent, moved, or closed with it. */
export function moved(handles: object, state: Snapshot, kind: "open" | "enter" | "stay" | "close") {
  const scope = scopes.get(handles)
  if (!scope) return
  if (kind === "close") {
    scope.over = "stop"
    scope.visit.until = scope.now()
    teller(scope).closing.push(scope.visit)
    return
  }
  if (kind === "open") scope.over = undefined
  if (kind !== "stay") turn(scope, state)
  scope.state = state
}

/** A send that a region dropped never reaches its parent. */
export function heed(handles: object, waiters: Set<Waiter>) {
  const scope = scopes.get(handles)
  if (!scope) return
  waiters.add((step, moment) => {
    if (step.status === "stale" && moment.event) note(scope, step, moment)
  })
}

function turn(scope: Scope, state: Snapshot, by?: Entry) {
  const at = scope.now()
  if (by) scope.visit.by = by
  else if (scope.visit.until === undefined) teller(scope).closing.push(scope.visit)
  scope.visit.until ??= at
  scope.visit = { state: state.state, since: at }
}

/** The scope whose steps tell about this one: itself, or the parent of a region. */
export function teller(scope: Scope): Scope {
  return scope.region && scope.above ? teller(scope.above) : scope
}

function write(
  scope: Scope,
  part: Pick<Entry, "kind"> & Partial<Omit<Entry, "at" | "source" | "from">>,
): Entry {
  const { log } = scope
  const entry: Entry = {
    at: scope.now(),
    source: scope,
    from: scope.state,
    starts: [],
    stops: [],
    ...part,
  }
  const { entries } = log.segments.at(-1)!
  entries.push(entry)
  scope.last = entry
  for (const watch of watchers) watch()
  // Start a segment between two runs, when the tree is at rest and its position can be restored.
  if (entries.length >= log.limit && !log.turning) {
    log.turning = true
    queueMicrotask(() => {
      log.turning = false
      log.segments.push({
        start: log.capture(),
        at: scope.now(),
        idle: !!log.root.over,
        entries: [],
      })
      if (log.segments.length > 2) log.dropped += log.segments.shift()!.entries.length
    })
  }
  return entry
}

function note(scope: Scope, step: NonNullable<Moment["step"]>, moment: Moment) {
  const event = moment.event as Event | undefined
  if (!event) {
    const kind = step === stopped ? "stop" : "pause"
    if (scope.over === kind) return
    scope.over = kind
    scope.visit.until = scope.now()
    // A child closes with the step of its parent, which lists it.
    if (scope.above && kind === "stop") {
      scope.above.below.delete(scope)
      const during = teller(scope.above).over === "stop" ? "stop" : undefined
      // A child that finished ended by itself, like a task that replied.
      if (!finished(scope, scope.state)) stop(scope.above, { name: label(scope), during })
    } else write(scope, { kind })
    return
  }
  const { actions } = moment as { actions?: object }
  const accepted = "state" in step
  const to = accepted ? scope.read() : undefined
  const chain = (step as Path)[trail]
  const stops = scope.ending
  scope.ending = []
  const entry = write(scope, {
    kind: "step",
    event,
    status: step.status,
    to,
    via: accepted ? (chain?.kind ?? step.kind) : undefined,
    rules: chain?.path,
    reason: step.status === "refused" ? (step as { reason?: unknown }).reason : undefined,
    read: step.status === "stale" && actions ? reads.get(actions)?.visit : undefined,
    stops,
  })
  if (moment.cursor) told.set(moment.cursor, entry)
  // A send from the view of a region arrives in an envelope of its own.
  const inner = moment.origin?.moment.cursor
  if (inner) told.set(inner, entry)
  for (const visit of scope.closing.splice(0)) visit.by = entry
  if (!accepted) return
  if (step.kind === "enter") turn(scope, to!, entry)
  scope.state = to!
}

/** The methods of a view belong to the current visit. */
export function bound(handles: object, send: object) {
  const scope = scopes.get(handles)
  if (scope) reads.set(send, { scope, visit: scope.visit })
}

/** Something was thrown. It ended the `last` delivery, or it is an error that no route handles. */
function failed(scope: Scope, { cause, last }: { cause: unknown; last?: true | undefined }) {
  if (!last) {
    const before = scope.log.segments.at(-1)!.entries.at(-1)
    // The same error can pass through several owners.
    if (!before || !("cause" in before) || !Object.is(before.cause, cause))
      write(scope, { kind: "error", cause })
    return
  }
  const entry = scope.last
  // The step limit interrupts the work, and looks like the last subscriber leaving.
  if (entry?.kind === "pause") {
    Object.assign(entry, { kind: "error" })
    scope.over = undefined
    scope.visit.until = undefined
  } else if (entry?.status !== "cancelled") return
  entry.cause = cause
}

export function label({ name, id }: Pick<Scope, "name" | "id">) {
  return id === undefined ? name! : `${name}[${String(id)}]`
}
/** The name of a job, seen from the scope whose steps tell about it. */
export function title(scope: Scope, name: string): string {
  return scope.region && scope.above ? title(scope.above, `${scope.name}.${name}`) : name
}

/** Whether a child has nothing left to do in this state, because its parent takes the result. */
export const finished = ({ owner }: Scope, state: Snapshot) => !!owner?.terminal?.(state)

export function began(
  handles: object,
  run: { readonly plan: Work; readonly due?: number | undefined },
) {
  const scope = scopes.get(handles)
  if (!scope) return
  // The timer itself decides when it is due, once it starts.
  scope.running.set(run, {
    plan: run.plan,
    since: scope.now(),
    get due() {
      return run.due
    },
  })
  teller(scope).last?.starts.push(title(scope, run.plan.name))
}

/** A restored run had replied before the save, so it never starts here. */
export function spent(handles: object, run: { readonly plan: Work }) {
  const scope = scopes.get(handles)
  scope?.running.set(run, { plan: run.plan, since: scope.now(), settled: true })
}

export function ended(
  handles: object,
  activation: object,
  kind: "enter" | "stay" | "leave" | "pause" | "stop",
) {
  const scope = scopes.get(handles)
  const job = scope?.running.get(activation)
  if (!scope || !job) return
  scope.running.delete(activation)
  if (job.settled) return
  stop(scope, {
    name: job.plan.name,
    during: kind === "pause" || kind === "stop" ? kind : undefined,
  })
}

/** Tell the step that stopped this work. */
function stop(
  scope: Scope,
  { name, during }: { name: string; during: "pause" | "stop" | undefined },
) {
  const owner = teller(scope)
  // A pause and a stop are written before their work ends. A step is written after. The step of a
  // parent already tells that its child closed.
  if (!during) owner.ending.push(title(scope, name))
  else if (owner.last?.kind === during) owner.last.stops.push(title(scope, name))
}

export function settled(handles: object, activation: object) {
  const job = scopes.get(handles)?.running.get(activation)
  if (job) job.settled = true
}

/** A service answered after its state, key or actor had moved on. */
export function late(handles: object, event: Event) {
  const scope = scopes.get(handles)
  if (scope)
    write(teller(scope), { kind: "late", event: { ...event, type: title(scope, event.type) } })
}

/** Follow the children that a production actor has and will start, since no session announces them there. */
export function descend(handles: Handles, scope: Scope, waitersOf: (child: object) => Waiters) {
  const hooks = handles[tree]?.hooks
  let found = true
  function visit() {
    // Regions are not here: they move in the steps of their parent.
    for (const family of scope.branches()?.values() ?? [])
      for (const { member, id, child } of family.values()) {
        const live = (child.active as { ref: Live } | undefined)?.ref
        if (!live || scopes.get(live.children)?.log === scope.log) continue
        const owner = { terminal: (state: Snapshot) => terminal(member, state) }
        owners.set(owner, { name: member.name, id, above: scope })
        const next = follow(live.children, {
          get: live.get,
          owner,
          waiters: waitersOf(live),
          // A child that starts later has a first state to tell.
          live: found,
        })
        next.over = scope.over && "pause"
        descend(live.children, next, waitersOf)
      }
  }
  hooks?.add(visit)
  scope.undo.push(() => hooks?.delete(visit))
  visit()
  found = false
}
