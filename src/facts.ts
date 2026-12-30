import { choose, start, type Branches, type Slot } from "./branches.js"
import { decision, skip } from "./edge.js"
import { read, type Targets } from "./graph.js"
import {
  finished,
  label,
  readOf,
  scopeOf,
  teller,
  title,
  type Entry,
  type Scope,
  type Visit,
  type Work,
} from "./journal.js"
import type { RuntimeModel } from "./machine.js"
import {
  bind,
  plain,
  runtime,
  snapshot,
  startup,
  trail,
  type Edge,
  type Event,
  type Path,
  type Snapshot,
} from "./model.js"
import { select } from "./select.js"
import { near, show, showAs, span } from "./show.js"
import { decided, terminal, type Node } from "./tree.js"
import type { Graph, WorkKind } from "./visual/graph.js"

// What an actor can tell about itself. `explain` prints it, and the inspector draws it.

type Arrow = Edge<Snapshot, Event>

// Every duration in one answer counts from the same moment.
let instants = /* @__PURE__ */ new WeakMap<object, number>()
/** Start another answer. */
export function begin() {
  instants = new WeakMap()
}
function nowOf({ log, now }: Scope) {
  const known = instants.get(log)
  if (known !== undefined) return known
  const at = now()
  instants.set(log, at)
  return at
}

export function locate(target: object): { scope?: Scope | undefined; visit?: Visit | undefined } {
  const { children, send } = target as { children?: object; send?: object }
  const read = readOf(target) ?? (send && readOf(send))
  if (read) return read
  const scope = scopeOf(target) ?? (children && scopeOf(children))
  const inner = scope ? undefined : unwrap(target)
  return inner ? locate(inner) : { scope }
}

/** The actor that an app means by a value, if it has a history. */
export const actorOf = (target: object): Scope | undefined => locate(target).scope

/** The view inside a Vue ref, a Svelte store or a Solid accessor. */
function unwrap(target: object): object | undefined {
  const inner: unknown =
    typeof target === "function"
      ? target.length
        ? undefined
        : (target as () => unknown)()
      : "value" in target
        ? target.value
        : "current" in target
          ? target.current
          : undefined
  return inner && typeof inner === "object" && "send" in inner ? inner : undefined
}

/** Where the app created an actor, without the frames of this library and of its packages. */
export function site({ log }: Scope) {
  const found = caller(log.origin)
  return found ? `created at ${found}` : ""
}
/** The file, line and column that called this library. */
export function caller(stack: string | undefined) {
  const frames = stack?.split("\n").slice(1) ?? []
  const own = frames.map(locationOf)[0]
  const home = own?.slice(0, own.lastIndexOf("/") + 1)
  const found = frames
    .map(locationOf)
    .find((at) => at && !(home && at.startsWith(home)) && !/\/node_modules\/|^node:/.test(at))
  return found?.replace(/^file:\/\//, "").replace(/\?[^:]*/, "")
}
const locationOf = (frame: string) =>
  /((?:\w+:\/\/|\/|node:|[A-Z]:\\)[^\s()]+)\)?$/.exec(frame)?.[1]

export const names = (list: Iterable<string>) => [...new Set(list)].join(", ") || "nothing"

/** Plain data, read without running its getters. A revoked proxy is not even that. */
function fields(value: unknown): Record<string, PropertyDescriptor> | undefined {
  try {
    return plain(value) ? Object.getOwnPropertyDescriptors(value) : undefined
  } catch {
    return undefined
  }
}
export const regionsOf = (scope: Scope) => [...scope.below].filter(({ region }) => region)

/** A state with its data. Regions keep a whole snapshot each under their name. */
export function place({ state, data }: Snapshot, scope?: Scope): string {
  const kept = data as Record<string, Snapshot | undefined> | undefined
  const parts =
    scope && fields(data) ? regionsOf(scope).filter(({ name }) => kept![name!]?.state) : []
  if (parts.length)
    return `${state} (${parts.map((part) => `${part.name}: ${place(kept![part.name!]!, part)}`).join(", ")})`
  return data === undefined ? state : `${state} ${show(data)}`
}

export function pathOf(scope: Scope): string {
  const own = scope.name === undefined ? "" : label(scope)
  const above = scope.above && pathOf(scope.above)
  return above ? `${above} › ${own}` : own
}
const earlier = (ms: number, word: string) => (ms < 1 ? `just ${word}` : `${span(ms)} ${word}`)
export function ago(scope: Scope, at: number) {
  const ms = nowOf(scope) - at
  return ms < 1 ? "just now" : `${span(ms)} ago`
}

export function headline(scope: Scope) {
  const { visit, over } = scope
  const path = pathOf(scope)
  const where = (path && path + ": ") + place(scope.read(), scope)
  if (over === "stop" || over === "pause") {
    const since = visit.until === undefined ? "" : " " + ago(scope, visit.until)
    return `${where}, ${over === "stop" ? "stopped" : "paused"}${since}`
  }
  return `${where} for ${span(nowOf(scope) - visit.since)}`
}

/** Why an actor runs no work at all. */
export const waits = ({ over, above }: Scope) =>
  over &&
  {
    wait: "Nothing runs yet, because nobody has subscribed to it.",
    pause: above
      ? "Its work is paused with that of its parent."
      : "Its work is paused, because its last subscriber left.",
    stop: "It drops every event, because it stopped.",
  }[over]

export const inside = (scope: Scope | undefined, above: Scope): boolean =>
  !!scope && (scope === above || inside(scope.above, above))

export function entriesOf(scope: Scope) {
  const owner = teller(scope)
  return scope.log.segments
    .flatMap(({ entries }) => entries)
    .filter(({ source }) => inside(source, owner))
}

export const capital = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1)

export const wrote = ({ type, data }: Event) =>
  data === undefined ? type : `${type} ${showAs(type, data, 40)}`
const thrown = (cause: unknown) =>
  cause instanceof Error ? show(cause) : `the value ${show(cause)}`
/** `lookup` for `lookup.done`. */
export const jobOf = (type: string) => type.replace(/\.(done|fail|each|after|when)(\..*)?$/, "")

export function outcome(entry: Entry): string {
  const { kind, status, from, to, source, event, reason, cause } = entry
  if (kind === "start") return `starts in ${place(from, source)}${effects(entry)}`
  if (kind === "error") return `reports ${thrown(cause)}`
  if (kind === "pause")
    return (source.above ? "pauses with its parent" : "the last subscriber left") + effects(entry)
  if (kind === "resume")
    return (source.above ? "resumes with its parent" : "a subscriber arrived") + effects(entry)
  if (kind === "stop") return `stops in ${place(from, source)}${effects(entry)}`
  if (kind === "late") return `dropped: ${tardy(entry)}`
  if (to) return movement(entry) + effects(entry)
  if (status === "refused") return `refused: ${show(reason)}`
  if (status === "ignored") return `ignored: ${from.state} does not take ${event!.type}`
  if (status === "stale") return `dropped: ${expired(entry)}`
  if (status === "stopped") return "dropped: the actor had stopped"
  return cause === undefined ? "dropped" : `threw ${thrown(cause)}, so nothing changed`
}

/** Why a reply came too late: the event that stopped its work, or the actor around it. */
function tardy({ event, source, at }: Entry): string {
  const job = jobOf(event!.type)
  const past = entriesOf(source.log.root).filter((entry) => entry.at <= at)
  function ender(scope: Scope, name: string): string | undefined {
    const by = past.filter((entry) => entry.source === scope && entry.stops.includes(name)).at(-1)
    if (by)
      return `${by.event ? `"${by.event.type}"` : `the ${by.kind}`} had stopped ${name} ${earlier(at - by.at, "earlier")}`
    return scope.above && ender(teller(scope.above), label(scope))
  }
  return ender(source, job) ?? `${job} had stopped`
}

/** Why a send was stale: the event that ended the visit it was read in. */
function expired({ read, at }: Entry) {
  if (!read) return "the state that it belonged to had ended"
  const { by, until = at } = read
  const how = by?.event
    ? `"${by.event.type}" had ended ${earlier(at - until, "before")}`
    : "had ended"
  return `it was sent from an earlier ${read.state}, which ${how}`
}

export function outdated(scope: Scope, visit: Visit) {
  const by = visit.by?.event ? `"${visit.by.event.type}"` : "a stop"
  const since = visit.until === undefined ? "" : " " + ago(scope, visit.until)
  return `This view is out of date: ${by} left ${visit.state}${since}, so its methods do nothing now.`
}

/** Where a step went, through every automatic rule. */
function movement({
  from,
  to,
  via,
  rules,
  event,
  source,
}: Pick<Entry, "from" | "to" | "via" | "rules" | "event" | "source">) {
  const stops = [from.state]
  const landed = rules?.length ? rules[0]!.from : to!.state
  if (via === "enter") stops.push(landed)
  for (const rule of rules ?? []) stops.push(rule.to)
  const { data } = to!
  if (stops.length === 1) return `stays in ${from.state}${change(from.data, data, source)}`
  const route =
    stops.length === 2 && stops[0] === stops[1] ? `enters ${landed} again` : stops.join(" → ")
  const inside = place(to!, source)
  if (regionsOf(source).length && inside.includes(" ("))
    return route + inside.slice(to!.state.length)
  const automatic = rules?.length ? ` (${names(rules.map((rule) => rule.event))})` : ""
  // A state that stores what the event carries would show it twice.
  return `${route}${automatic}${data === undefined || data === event?.data ? "" : " " + show(data, 60)}`
}

function change(from: unknown, to: unknown, scope: Scope) {
  if (Object.is(from, to)) return ""
  const [before, after] = [fields(from), fields(to)]
  if (!before || !after) return `: ${show(to, 60)}`
  const regions = new Map(regionsOf(scope).map((region) => [region.name, region]))
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => !Object.is(before[key]?.value, after[key]?.value),
  )
  const parts = keys.slice(0, 3).map((key) => {
    const region = regions.get(key)
    const [then, now] = [before[key]?.value, after[key]?.value].map((value: unknown) =>
      region ? place(value as Snapshot, region) : showAs(key, value, 30),
    )
    return then === now ? `${key} ${now} again` : `${key} ${then} → ${now}`
  })
  if (keys.length > 3) parts.push(`${keys.length - 3} more`)
  return parts.length ? `: ${parts.join(", ")}` : ""
}

/** Summarize large families of keyed children by count. */
function roster(list: readonly string[]) {
  const rows = new Map<string, string[]>()
  for (const name of new Set(list)) {
    const row = name.split("[", 1)[0]!
    const keys = rows.get(row)
    if (keys) keys.push(name)
    else rows.set(row, [name])
  }
  return names(
    [...rows].flatMap(([row, keys]) => (keys.length > 3 ? [`${row} ×${keys.length}`] : keys)),
  )
}

export function effects({ starts, stops }: Pick<Entry, "starts" | "stops">) {
  if (!starts.length && !stops.length) return ""
  const started = new Set(starts)
  const stopped = new Set(stops)
  return (
    [
      ["stops", stops.filter((name) => !started.has(name))],
      ["restarts", starts.filter((name) => stopped.has(name))],
      ["starts", starts.filter((name) => !stopped.has(name))],
    ] as const
  )
    .map(([verb, list]) => (list.length ? `, ${verb} ${roster(list)}` : ""))
    .join("")
}

/** The regions of the current state that know this event, whether they take it now or not. */
function sharers(scope: Scope, event: string) {
  return regionsOf(scope).filter(
    ({ over, model }) => !over && model?.edges.some((edge) => edge.event === event),
  )
}
const takesNow = (scope: Scope, event: string): boolean => {
  const { state } = scope.read()
  const parts = sharers(scope, event)
  if (parts.length) return parts.some((part) => takesNow(part, event))
  return scope.model!.edges.some((edge) => edge.from === state && edge.event === event)
}

/** The states that an event can lead to. */
export function goals(scope: Scope, event: string): string {
  const { state } = scope.read()
  const parts = sharers(scope, event).filter((part) => takesNow(part, event))
  if (parts.length) return parts.map((part) => `${part.name}: ${goals(part, event)}`).join(", ")
  const own = scope.model!.edges.filter((edge) => edge.from === state && edge.event === event)
  return names(own.map(({ kind, to }) => (kind === "stay" ? "stays" : to))).replaceAll(", ", " or ")
}

/** The events that the current state takes. */
export function takes(scope: Scope): string[] {
  const { model } = scope
  const { state } = scope.read()
  if (!model) return []
  const internal = new Set<string>(model.internal)
  const events = model.edges.flatMap(({ from, event }) =>
    from === state && !internal.has(event) && takesNow(scope, event) ? [event] : [],
  )
  return [...new Set(events)]
}

/** A guard or a key as its author wrote it. */
export function code(test: (data: never) => unknown) {
  const text = Function.prototype.toString.call(test).replace(/\s+/g, " ")
  return text.length > 100 || text.includes("[native code]") ? "" : text
}

/** A guard is the author's code, so quote it: its answer alone does not tell which field to fix. */
function guard(test: (data: unknown) => unknown, data: unknown) {
  const text = code(test) && `: ${code(test)}`
  try {
    const passes = !!test(data)
    return { passes, says: `is ${passes}${text}` }
  } catch (cause) {
    return { passes: false, says: `throws ${thrown(cause)}${text}` }
  }
}

/** Work that the current state declares, or a rule that it tries by itself. */
export type Job = {
  readonly name: string
  readonly kind: WorkKind | "rule"
  /** Whether it can still move the actor. */
  readonly live: boolean
  /** What it does, or why it does not run. */
  readonly says: string
  /** The milliseconds left on a timer. */
  readonly due?: number
}

/** What can still move the actor, and what declared work does not run. */
export function jobs(scope: Scope, prefix = ""): Job[] {
  const { model, below } = scope
  if (!model) return []
  const { state, data } = scope.read()
  const found: Job[] = []
  const replies = (name: string) => {
    const events = model.edges.flatMap(({ from, event }) =>
      from === state && jobOf(event) === name ? [event] : [],
    )
    return [...new Set(events)]
      .map((event) => `${event.slice(name.length + 1)} → ${goals(scope, event)}`)
      .join(", ")
  }
  for (const plan of model.plans) {
    if (plan.kind === "parallel") continue
    if (plan.kind === "child") {
      if (!plan.from.has(state)) continue
      for (const { name } of plan.members) {
        const live = [...below].filter((child) => !child.region && child.name === name)
        const child = { kind: "child", live: false, name: prefix + name } as const
        for (const item of live)
          found.push({
            ...child,
            name: prefix + label(item),
            live: true,
            says: `child, in ${place(item.read(), item)}`,
          })
        if (live.length) continue
        const test = plan.when && guard(plan.when, data)
        const says =
          test && !test.passes
            ? `child: its when ${test.says}`
            : plan.keys
              ? "children: no key selects one, or they finished"
              : "child: it finished, or has not started yet"
        found.push({ ...child, says })
      }
      continue
    }
    if (!plan.from.has(state)) continue
    const { kind } = plan
    const name = prefix + plan.name
    const job = [...scope.running.values()].find((entry) => entry.plan === plan)
    if (job && !job.settled) {
      const next = replies(plan.name)
      const spent = nowOf(scope) - job.since
      if (plan.kind !== "timer") {
        const says = `${kind} running for ${span(spent)}${next && ": " + next}`
        found.push({ name, kind, live: true, says })
        continue
      }
      const left = plan.ms !== undefined ? plan.ms - spent : Number(plan.key?.(data)) - nowOf(scope)
      const due = job.due === undefined ? left : job.due - nowOf(scope)
      const of = plan.ms !== undefined ? ` of ${span(plan.ms)},` : ""
      const when = due < 0 ? `${span(-due)} ago` : `in ${span(due)}`
      found.push({ name, kind, live: true, due, says: `timer${of} due ${when}: ${next}` })
      continue
    }
    const test = plan.when && guard(plan.when, data)
    const why = job
      ? `it ${kind === "timer" ? "fired" : "replied"} since ${state} was entered`
      : test && !test.passes
        ? `its when ${test.says}`
        : "it has not started"
    found.push({ name, kind, live: false, says: `${kind}: ${why}` })
  }
  for (const { event, test } of model[runtime].rules?.get(state) ?? []) {
    const { passes, says } = guard(test, data)
    const but = passes ? ", but its branch declined" : ""
    found.push({
      name: prefix + event,
      kind: "rule",
      live: false,
      says: `automatic rule: its test ${says}${but}`,
    })
  }
  for (const region of below)
    if (region.region && !region.over) found.push(...jobs(region, `${prefix}${region.name}.`))
  return found
}

/** The shortest list of events that leads to a state that takes this one. */
function route(
  model: RuntimeModel,
  { from, event }: { from: string; event: string },
): Arrow[] | undefined {
  const via = new Map<string, Arrow | undefined>([[from, undefined]])
  for (const state of via.keys()) {
    for (const edge of model.edges) {
      if (edge.from !== state) continue
      if (edge.event === event) {
        const path: Arrow[] = []
        for (let at = via.get(state); at; at = via.get(at.from)) path.push(at)
        return path.reverse()
      }
      if (!via.has(edge.to)) via.set(edge.to, edge)
    }
  }
  return undefined
}

/** An answer, sentence by sentence. The branches of an event stand where they were tried. */
export type Line = string | Choice

/** What an event would do now, branch by branch. Mappers are pure, so asking changes nothing. */
export function forecast(scope: Scope, event: Event, given = event.data !== undefined): Line[] {
  const root = teller(scope)
  const { model, over } = root
  if (over === "stop") return [`"${event.type}" would be dropped, because the actor stopped.`]
  if (!model) return ["What an event would do needs a development build."]
  const state = root.read()
  const lines: Line[] = []
  const says = `"${event.type}"${event.data === undefined ? "" : " " + show(event.data, 40)}`
  if ((model.internal as readonly string[]).includes(event.type))
    lines.push(`Only the machine itself sends "${event.type}". When it does:`)
  let step: ReturnType<RuntimeModel["attempt"]> & Path
  try {
    step = model.attempt(state, event)
  } catch (cause) {
    lines.push(`${says} would throw ${thrown(cause)}, and change nothing.`)
    lines.push(...branches(root, event))
    if (!given && event.data === undefined)
      lines.push(
        `No data was passed. If the event carries some, add it: explain(app, "${event.type}", data).`,
      )
    return lines
  }
  if (step.status === "accepted") {
    const chain = step[trail]
    const to = snapshot<Snapshot>(step)
    const next = {
      from: state,
      to,
      event,
      source: root,
      via: chain?.kind ?? step.kind,
      rules: chain?.path,
    }
    lines.push(
      `${says} would be accepted: ${movement(next)}${effects(consequences(root, { step, event }))}.`,
    )
    if (step.outputs.length)
      lines.push(`It would emit ${step.outputs.map((item) => show(item, 40)).join(", ")}.`)
  } else if (step.status === "refused")
    lines.push(`${says} would be refused: ${show(step.reason)}.`)
  else lines.push(...missing(root, event.type))
  if (step.status !== "ignored") lines.push(...branches(root, event))
  if (scope !== root) lines.push(...branches(scope, event))
  return lines
}

function missing(root: Scope, type: string) {
  const { model } = root
  const { state } = root.read()
  const parts = sharers(root, type)
  const lines = [`"${type}" would be ignored: ${place(root.read(), root)} does not take it.`]
  if (parts.length) return [...lines, ...parts.flatMap((part) => directions(part, type))]
  const known = [model!, ...regionsOf(root).map((part) => part.model!)]
  if (known.some(({ edges }) => edges.some(({ event }) => event === type)))
    return [`"${type}" would be ignored: ${state} does not take it.`, ...directions(root, type)]
  const internal = new Set<string>(known.flatMap((part) => part.internal))
  const all = known.flatMap(({ edges }) => edges.map(({ event }) => event))
  const close = near(
    type,
    all.filter((name) => !internal.has(name)),
  )
  return [
    `"${type}" would be ignored: no state takes it.${close ? ` Did you mean "${close}"?` : ""}`,
  ]
}

/** Where an event is taken, and the events that lead there. */
function directions(scope: Scope, type: string) {
  const { state } = scope.read()
  const holders = scope.model!.edges.flatMap(({ from, event }) => (event === type ? [from] : []))
  if (!holders.length) return []
  const prefix = scope.region ? `In ${scope.name}, ` : ""
  const path = route(scope.model!, { from: state, event: type })
  const steps = path?.map(({ event, to }) => `${event} → ${to}`).join(", then ")
  return [
    `${prefix}${names(holders)} ${new Set(holders).size === 1 ? "takes" : "take"} it.`,
    ...(steps
      ? [`Shortest way there: ${steps}.`]
      : path
        ? []
        : [`No event leads from ${state} to there.`]),
  ]
}

/** An ordered choice, up to the branch that decides. */
export type Choice = {
  readonly event: string
  readonly state: string
  readonly rows: readonly { readonly name: string; readonly result: string }[]
}
function branches(scope: Scope, event: Event): Choice[] {
  const { model } = scope
  if (!model) return []
  const { state, data, history } = scope.read()
  let targets: Targets | undefined
  const methods = model[bind]({ state, data }, { send: (_, routes) => void (targets = routes) })
  ;(methods as Record<string, (() => void) | undefined>)[event.type]?.()
  if (!targets || targets.length < 2) return []
  const rows: Choice["rows"][number][] = []
  let decided = false
  let selected: readonly Targets[number][] | undefined
  let input = event.data
  let previous
  for (const target of targets) {
    const { to, map, resume } = target
    const name = to === null ? "stay" : `to ${to}`
    let result = "not tried"
    if (!decided && resume !== undefined) {
      decided = history?.[resume]?.state === to
      result = decided
        ? "chosen: the group remembers it"
        : "skipped: the group remembers another state"
    } else if (!decided)
      try {
        selected ??= targets.pick?.(event.data) ?? targets
        if (selected !== targets && !selected.includes(target)) {
          rows.push({ name, result: "skipped: the result belongs to another branch" })
          continue
        }
        if (map?.[read] !== previous) {
          previous = map?.[read]
          input = previous ? previous(data, event.data) : event.data
        }
        const value = map?.(data, input)
        const verdict = (value as { [decision]?: unknown } | null | undefined)?.[decision]
        decided = value !== skip
        result = !decided
          ? "skipped: its mapper returned f.skip"
          : verdict && "reason" in (value as object)
            ? "chosen: its mapper refuses"
            : "chosen"
      } catch (cause) {
        decided = true
        result = `throws ${thrown(cause)}`
      }
    rows.push({ name, result })
  }
  return [{ event: event.type, state, rows }]
}

type Effects = Pick<Entry, "starts" | "stops">
type Commit = {
  readonly step: Path & Snapshot & { readonly kind: "enter" | "stay" }
  readonly event: Event
}

/** The work that a commit would stop and start. The scheduler decides, and nothing runs. */
function consequences(scope: Scope, commit: Commit): Effects {
  try {
    const parts = [ownEffects(scope, commit), ...regionsOf(scope).flatMap(moves)]
    return {
      starts: parts.flatMap(({ starts }) => starts),
      stops: parts.flatMap(({ stops }) => stops),
    }
  } catch {
    // A guard that throws would cancel the event. The live actor reports it better than a guess.
    return { starts: [], stops: [] }
  }

  function moves(part: Scope): Effects[] {
    const { step, event } = commit
    const next = (step.data as Record<string, Snapshot | undefined> | undefined)?.[part.name!]
    // A step that enters the parent closes every region, and opens the ones of the new state.
    if (step.kind === "enter")
      return [
        closing(part),
        ...(next ? [consequences(idle(part), { step: { kind: "enter", ...next }, event })] : []),
      ]
    if (part.over || !next || next === part.read()) return []
    const move = decided.get(step)?.get(part.name!)
    return [
      consequences(part, {
        step: move?.state === next ? (move.step as Commit["step"]) : { kind: "enter", ...next },
        event: move?.state === next ? move.event : event,
      }),
    ]
  }
}
/** What a region stops when it closes: all that runs in it. */
const closing = (part: Scope): Effects => ({
  starts: [],
  stops: [
    ...[...part.running.values()].flatMap(({ plan, settled }) =>
      settled ? [] : [title(part, plan.name)],
    ),
    ...regionsOf(part).flatMap((inner) => closing(inner).stops),
  ],
})
/** A region before any of its work started. */
const idle = (part: Scope): Scope => ({
  ...part,
  running: new Map(),
  below: new Set(regionsOf(part).map(idle)),
})

function ownEffects(scope: Scope, { step, event }: Commit): Effects {
  const { model } = scope
  const starts: string[] = []
  const stops: string[] = []
  const finishing = finished(scope, step)
  const running = new Map([...scope.running.values()].map((job) => [job.plan, job]))
  const jobs = model!.plans.filter((plan): plan is Work => !("members" in plan))
  const open = ({ plan }: { plan: Work }) => ({ plan })
  // A region that never opened has no state to read.
  const before = running.size
    ? select(
        jobs.filter((plan) => running.has(plan)),
        { step: scope.read(), open },
      )
    : undefined
  const after = select(jobs, {
    step,
    previous: before,
    input: !(model!.internal as readonly string[]).includes(event.type),
    closing: finishing,
    open,
  })

  const children = model!.plans.filter((plan) => plan.kind === "child")
  const previous = scope.branches()
  const next = finishing ? new Map() : choose(children, { step, previous })
  for (const [plan, family] of previous ?? [])
    for (const [key, slot] of family)
      if (slot.child.active && next.get(plan)?.get(key) !== slot) stops.push(nameOf(slot))
  for (const [plan, family] of before ?? [])
    for (const [key, run] of family)
      if (after.get(plan)?.get(key) !== run && !running.get(plan)!.settled) stops.push(plan.name)
  if (!teller(scope).over) {
    start(next, {
      plans: model!.plans.filter((plan) => plan.kind !== "parallel"),
      ready: () => true,
      work(index) {
        const plan = jobs[index]!
        for (const [key, run] of after.get(plan) ?? [])
          if (before?.get(plan)?.get(key) !== run) starts.push(plan.name)
      },
      launch: (slot) => void (slot.child.active || starts.push(nameOf(slot))),
    })
  }
  const titled = (list: string[]) => list.map((name) => title(scope, name))
  return { starts: titled(starts), stops: titled(stops) }
}
const nameOf = ({ member, id }: Slot<unknown>) => label({ name: member.name, id })

/** What one step did, and why. `then` is the actor before the step, when it is not live any more. */
export function tell(entry: Entry, then?: Scope): Line[] {
  const { source, event, read, status, from, to } = entry
  const lines: Line[] = [to ? `Accepted: ${outcome(entry)}.` : `${capital(outcome(entry))}.`]
  if (status === "stale" && read) {
    const now = source.read()
    lines.push(`The actor was in ${place(from, source)} when it arrived.`)
    if (source.model && source.over !== "stop")
      lines.push(`Read the view again before you send: ${now.state} takes ${names(takes(source))}.`)
  }
  if (status === "ignored" && source.model && !source.region)
    lines.push(...missing({ ...source, read: () => from }, event!.type).slice(1))
  const scope = then ?? source
  if (!to && event && !/^(stale|stopped)$/.test(status!) && scope.model && scope.read() === from)
    lines.push(...branches(scope, event))
  return lines
}

/** Every step of an actor and of everything below it, oldest first. */
export const stepsOf = ({ log }: Scope) => log.segments.flatMap(({ entries }) => entries)

/**
 * The actor as it stood after one of its steps, with everything below it. The functions above read
 * it like a live one. What the log forgot is taken from what came after it.
 */
export function rewind(root: Scope, entry: Entry): Scope {
  const all = stepsOf(root)
  const end = all.indexOf(entry) + 1
  const [past, later] = [all.slice(0, end), all.slice(end)]
  const latest = [...past].reverse()
  const sources = new Set(all.map(({ source }) => source))
  const ends = new Map(past.map((item) => [item.source, item]))
  const births = new Map(
    all.flatMap(({ source, kind }, i) => (kind === "start" ? [[source, i] as const] : [])),
  )
  const log = { ...root.log }

  function stateOf(scope: Scope, above?: Scope): Snapshot | undefined {
    if (scope.region)
      return (above!.read().data as Record<string, Snapshot | undefined> | undefined)?.[scope.name!]
    const own = ends.get(scope)
    if (own) return own.to ?? own.from
    return later.find(({ source }) => source === scope)?.from ?? scope.read()
  }
  function overOf(scope: Scope): Scope["over"] {
    const last = latest.find(
      ({ source, kind }) => source === scope && /^(start|pause|resume|stop|error)$/.test(kind),
    )
    if (last?.kind === "stop" || last?.kind === "pause") return last.kind
    return last?.kind === "start" && scope.last === last && scope.over === "wait"
      ? "wait"
      : undefined
  }
  /**
   * The children that a scope held then. The scheduler chooses them again for each step, from where the
   * log starts. A slot is one visit to a child, and `since` is the step that opened it. The slots in
   * `waiting` opened while no work ran, so their children had not started.
   */
  function held(scope: Scope, node: Node) {
    const plans = (scope.model?.plans ?? []).filter((plan) => plan.kind === "child")
    const since = new Map<Slot<unknown>, number>()
    const waiting = new Set<Slot<unknown>>()
    let idle = overOf(scope) === "wait"
    let branches: Branches<unknown> | undefined
    function hold(index: number, entry: Parameters<typeof choose<unknown>>[1]) {
      branches = finished(scope, entry.step) ? new Map() : choose(plans, entry)
      for (const family of branches.values())
        for (const slot of family.values()) {
          if (since.has(slot)) continue
          since.set(slot, index)
          if (idle) waiting.add(slot)
        }
    }
    function open(index: number, step: Snapshot, restore: Node["children"] = {}) {
      try {
        hold(index, { step, restore })
      } catch {
        // A key or guard that throws kept every child from starting.
      }
    }
    open(-1, node, node.children)
    for (const [index, { source, kind, via, rules, from, to }] of past.entries()) {
      if (source !== scope) continue
      if (kind === "pause") idle = true
      else if (kind === "stop") branches = undefined
      else if (kind === "resume") {
        idle = false
        waiting.clear()
        if (!branches) open(index, from)
      } else if (to) {
        const entered = via === "enter" || rules?.some((rule) => rule.kind === "enter")
        const trailed = rules && { [trail]: { path: [...rules], kind: via! } }
        const step = { ...to, ...trailed, kind: entered ? "enter" : "stay" } as const
        hold(index, { step, previous: branches })
      }
    }
    return { branches, since, waiting }
  }
  function workOf(scope: Scope): Scope["running"] {
    const running: Scope["running"] = new Map()
    const owner = teller(scope)
    const mine = past.filter(({ source }) => source === owner)
    const next = later.filter(({ source }) => source === owner)
    const visit = mine.map(({ via, kind }) => via === "enter" || kind === "start").lastIndexOf(true)
    for (const plan of scope.model?.plans ?? []) {
      if ("members" in plan) continue
      const name = title(scope, plan.name)
      const replied = ({ event }: Entry) =>
        event !== undefined && jobOf(event.type) === name && !event.type.startsWith(name + ".each")
      const began = mine.map(({ starts }) => starts.includes(name)).lastIndexOf(true)
      const ended = mine.map(({ stops }) => stops.includes(name)).lastIndexOf(true)
      // Work with items runs once for each, so some can go on when others end.
      const count = (list: readonly string[]) => list.filter((item) => item === name).length
      let left = 0
      if ("items" in plan && plan.items)
        for (const item of mine) {
          left = Math.max(0, left - count(item.stops)) + count(item.starts)
          // One reply ends a whole batch, but only one source of a watch.
          if (replied(item)) left = plan.kind === "watch" ? left - 1 : 0
        }
      if (began < 0 && ended < 0) {
        const first = next.find((item) => item.starts.includes(name) || touches(item, name))
        const live = [...scope.running.values()].find((job) => job.plan === plan)
        if (first ? touches(first, name) : live)
          running.set(plan, live ?? { plan, since: log.segments[0]!.at })
      } else if (began >= ended || left > 0) {
        const settled = mine.slice(began + 1).some(replied)
        if (settled && !plan.group && began < visit) continue
        running.set(plan, { plan, since: mine[began]!.at, ...(settled && { settled }) })
      }
      function touches(item: Entry, name: string) {
        return item.stops.includes(name) || replied(item)
      }
    }
    return running
  }
  function build(scope: Scope, node: Node, above?: Scope): Scope | undefined {
    const state = stateOf(scope, above)
    if (!state) return undefined
    const owner = teller(scope)
    const entered = latest.find(
      ({ source, kind, via, from, to }) =>
        source === owner &&
        (kind === "start" ||
          via === "enter" ||
          (scope.region &&
            (from.data as Record<string, unknown> | undefined)?.[scope.name!] !==
              (to?.data as Record<string, unknown> | undefined)?.[scope.name!])),
    )
    const { branches, since, waiting } = held(scope, node)
    const made: Scope = {
      ...scope,
      ...(above && { above }),
      log,
      state,
      read: () => state,
      now: () => entry.at,
      running: workOf(scope),
      below: new Set(),
      visit: { state: state.state, since: entered?.at ?? log.segments[0]!.at },
      over: scope.region ? above!.over : overOf(scope),
      branches: () => branches,
    }
    for (const child of new Set([...scope.below, ...sources])) {
      if (child.above !== scope) continue
      if (child.region) {
        const below = build(child, { ...child.state, children: {} }, made)
        if (below) made.below.add(below)
        continue
      }
      const slot = slotOf(branches, child)
      const birth = births.get(child) ?? -1
      if (!slot || birth < since.get(slot)! || birth >= end) continue
      const own = ends.get(child)
      const now = own ? (own.to ?? own.from) : slot.child.saved
      if (now && finished(child, now)) slot.child = { saved: { ...now, children: {} } }
      else {
        const start = slot.child.saved ?? { ...(all[birth]?.from ?? child.state), children: {} }
        const below = build(child, start, made)!
        made.below.add(below)
        slot.child = { active: below }
      }
    }
    // The log can forget a child that it started with, and a step comes before the children that it
    // starts. A child without either never started, because its `initial` threw.
    const next = later.findIndex(
      ({ source, kind }) => source === scope && !/^(error|late)$/.test(kind),
    )
    const starting = new Set(
      later
        .slice(0, next < 0 ? undefined : next)
        .flatMap(({ source, kind }) =>
          kind === "start" && source.above === scope ? [slotOf(branches, source)] : [],
        ),
    )
    for (const family of branches?.values() ?? [])
      for (const slot of family.values()) {
        const { active, saved } = slot.child
        if (active || waiting.has(slot)) continue
        if (saved ? !terminal(slot.member, saved) : starting.has(slot))
          slot.child = { active: true }
      }
    return made
  }
  return build(root, log.segments[0]!.start)!
}

/** The visit to a child that it belongs to, if its parent still holds one. */
function slotOf(branches: Branches<unknown> | undefined, { name, id }: Scope) {
  for (const [{ members }, family] of branches ?? []) {
    const member = members.find((item) => item.name === name)
    if (member) return family.get(id ?? member)
  }
  return undefined
}

/** What a machine declares, by name. Mappers and guards do not run. */
export function outline(model: RuntimeModel): Graph {
  const internal = new Set<string>(model.internal)
  const { groups = {} } = model as {
    groups?: Record<string, { readonly names: readonly string[] }>
  }
  // A region names its state here only: its plan belongs to the whole machine.
  const homes = model[runtime].children
  const work = model.plans.flatMap((plan) =>
    model.states.flatMap((state): Graph["work"] => {
      if (plan.kind === "child" || plan.kind === "parallel") {
        const kind = plan.kind === "child" ? "child" : "region"
        return plan.members
          .filter(({ name }) => homes?.get(name)?.has(state))
          .map(({ name }) => ({ state, name, kind }))
      }
      if (!plan.from.has(state)) return []
      const { name, kind } = plan
      return [{ state, name, kind }]
    }),
  )
  return {
    initial: (model[startup]() as Path)[trail]?.path[0]?.from ?? (model.initial as Snapshot).state,
    states: model.states,
    groups: Object.fromEntries(Object.entries(groups).map(([name, { names }]) => [name, names])),
    edges: model.edges.map(({ from, event, to, kind, automatic }) => ({
      from,
      event,
      to,
      kind,
      ...(automatic
        ? { sender: "rule" as const }
        : internal.has(event) && { sender: "work" as const }),
    })),
    work,
  }
}
