import type { Plan } from "./activity.js"
import type { Key } from "./actor.js"
import { decision, skip } from "./edge.js"
import type { Target } from "./graph.js"
import {
  descend,
  entryOf,
  follow,
  label,
  readOf,
  running,
  scopeOf,
  type Entry,
  type Model,
  type Scope,
  type Visit,
} from "./journal.js"
import {
  bind,
  invalid,
  plain,
  runtime,
  snapshot,
  toEvent,
  trail,
  type Edge,
  type Event,
  type Path,
  type Snapshot,
} from "./model.js"
import { observers, Trail } from "./ref.js"
import type { Waiter } from "./send.js"
import { near, show, span } from "./show.js"
import { encodeKey, type Handles, type Live, type Node } from "./tree.js"

type Arrow = Edge<Snapshot, Event>
type Row = readonly string[]

/**
 * Say why an actor is where it is, in plain text. Pass whatever you hold: an actor, a child, the
 * view of a component, its `send`, the result of a send or a simulation. Add an event to learn what
 * it would do now, and why not. Without arguments, list the actors in memory.
 *
 * Development builds remember recent events on their own. In production, start with `record`.
 */
export function explain(): string
export function explain(target: object): string
export function explain(target: object, event: string | Event, data?: unknown): string
export function explain(...args: [] | [object] | [object, string | Event, unknown?]): string {
  instants = new WeakMap()
  if (!args.length) return overview()
  const [target, input, data] = args
  if (input !== undefined && typeof toEvent(input)?.type !== "string")
    return `The event is its name or { type, data }, and got ${show(input)}.`
  if (!target || (typeof target !== "object" && typeof target !== "function"))
    return `explain needs an actor, a view or the result of a send, and got ${show(target)}.`
  const sent = Trail.of(target)
  if (sent) {
    const entry = entryOf(sent)
    if (!entry) return forgotten(target as { status?: string })
    return input === undefined
      ? story(entry)
      : forecast(entry.source, toEvent(input, data), args.length > 2)
  }
  const { scope, visit } = locate(target)
  if (!scope) return unknown(target, input === undefined ? undefined : toEvent(input, data))
  const old = visit && visit !== scope.visit ? outdated(scope, visit) + "\n\n" : ""
  if (input === undefined) return old + report(scope)
  return (
    (old && old + "From the current view:\n\n") + forecast(scope, toEvent(input, data), args.length > 2)
  )
}

// Every duration in one answer counts from the same moment.
let instants = /* @__PURE__ */ new WeakMap<object, number>()
function nowOf({ log, now }: Scope) {
  const known = instants.get(log)
  if (known !== undefined) return known
  const at = now()
  instants.set(log, at)
  return at
}

function locate(target: object): { scope?: Scope | undefined; visit?: Visit | undefined } {
  const { children, send } = target as { children?: object; send?: object }
  const read = readOf(target) ?? (send && readOf(send))
  if (read && !read.scope.log.closed) return read
  const scope = scopeOf(target) ?? (children && scopeOf(children))
  const inner = scope ? undefined : unwrap(target)
  return inner ? locate(inner) : { scope }
}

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
    return "explain needs an actor, a child, a view, its send, or the result of a send."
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
  return section(`${found.length} ${found.length === 1 ? "actor" : "actors"} in memory`, rows).join("")
}

/** Where the app created an actor, without the frames of this library and of its packages. */
function site({ log }: Scope) {
  const frames = log.origin?.split("\n").slice(1) ?? []
  const own = frames.map(locationOf)[0]
  const home = own?.slice(0, own.lastIndexOf("/") + 1)
  const found = frames
    .map(locationOf)
    .find((at) => at && !(home && at.startsWith(home)) && !/\/node_modules\/|^node:/.test(at))
  return found ? `created at ${found.replace(/^file:\/\//, "").replace(/\?[^:]*/, "")}` : ""
}
const locationOf = (frame: string) => /((?:\w+:\/\/|\/|node:|[A-Z]:\\)[^\s()]+)\)?$/.exec(frame)?.[1]

const names = (list: Iterable<string>) => [...new Set(list)].join(", ") || "nothing"

/** Align every column but the last one. A long cell pushes its own line only. */
function table(rows: readonly Row[]) {
  const width = (column: number) =>
    Math.min(36, Math.max(...rows.map((row) => row[column]?.length ?? 0)))
  const line = (row: Row) =>
    row.map((cell, i) => (i < row.length - 1 ? cell.padEnd(width(i)) : cell)).join("  ")
  return rows.map((row) => `  ${line(row)}`.trimEnd()).join("\n")
}

function section(title: string, rows: readonly Row[]) {
  const shown = rows.length > 20 ? [...rows.slice(0, 19), [`${rows.length - 19} more`]] : rows
  return rows.length ? [`${title}\n${table(shown)}`] : []
}

/** Plain data, read without running its getters. A revoked proxy is not even that. */
function fields(value: unknown): Record<string, PropertyDescriptor> | undefined {
  try {
    return plain(value) ? Object.getOwnPropertyDescriptors(value) : undefined
  } catch {
    return undefined
  }
}
const regionsOf = (scope: Scope) => [...scope.below].filter(({ region }) => region)

/** A state with its data. Regions keep a whole snapshot each under their name. */
function place({ state, data }: Snapshot, scope?: Scope): string {
  const kept = data as Record<string, Snapshot | undefined> | undefined
  const parts = scope && fields(data) ? regionsOf(scope).filter(({ name }) => kept![name!]?.state) : []
  if (parts.length)
    return `${state} (${parts.map((part) => `${part.name}: ${place(kept![part.name!]!, part)}`).join(", ")})`
  return data === undefined ? state : `${state} ${show(data)}`
}

function pathOf(scope: Scope): string {
  const own = scope.name === undefined ? "" : label(scope)
  const above = scope.above && pathOf(scope.above)
  return above ? `${above} › ${own}` : own
}
const earlier = (ms: number, word: string) => (ms < 1 ? `just ${word}` : `${span(ms)} ${word}`)
function ago(scope: Scope, at: number) {
  const ms = nowOf(scope) - at
  return ms < 1 ? "just now" : `${span(ms)} ago`
}

function headline(scope: Scope) {
  const { visit, over } = scope
  const path = pathOf(scope)
  const where = (path && path + ": ") + place(scope.read(), scope)
  if (over === "stop" || over === "pause") {
    const since = visit.until === undefined ? "" : " " + ago(scope, visit.until)
    return `${where}, ${over === "stop" ? "stopped" : "paused"}${since}`
  }
  return `${where} for ${span(nowOf(scope) - visit.since)}`
}

const inside = (scope: Scope | undefined, above: Scope): boolean =>
  !!scope && (scope === above || inside(scope.above, above))
/** A region moves in the steps of its parent, so its history is there too. */
const teller = (scope: Scope): Scope => (scope.region && scope.above ? teller(scope.above) : scope)

function entriesOf(scope: Scope) {
  const owner = teller(scope)
  return scope.log.segments
    .flatMap(({ entries }) => entries)
    .filter(({ source }) => inside(source, owner))
}

function report(scope: Scope): string {
  const { over, model } = scope
  const status =
    over === "wait"
      ? ["Nothing runs yet, because nobody has subscribed to it."]
      : over === "pause"
        ? ["Its work is paused, because its last subscriber left."]
        : over === "stop"
          ? ["It drops every event, because it stopped."]
          : []
  return [
    [
      headline(scope),
      ...status,
      ...(scope.above ? [] : [site(scope)].filter(Boolean).map(capital)),
    ].join("\n"),
    ...history(scope, entriesOf(scope), "History"),
    ...(model && !over ? work(scope) : []),
    ...(over === "stop" ? [] : section("Takes", takes(scope))),
    ...(model ? [] : ["Running work and destinations need a development build."]),
  ].join("\n\n")
}
const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1)

/** Keystrokes, a loop and the start of many keyed children each read as one. */
function similar(a: Entry, b: Entry) {
  if (a.kind !== b.kind) return false
  if (a.kind === "start")
    return (
      a.source.id !== undefined && a.source.name === b.source.name && a.source.above === b.source.above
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
    run[0]!.kind === "start" && run.length < 5 ? run.map((entry) => [entry]) : [run],
  )
  const shown = lines.slice(-12)
  const rows = shown.map((run): Row => {
    const entry = run.at(-1)!
    if (run.length > 1 && entry.kind === "start")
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

const wrote = ({ type, data }: Event) => (data === undefined ? type : `${type} ${show(data, 40)}`)
const thrown = (cause: unknown) => (cause instanceof Error ? show(cause) : `the value ${show(cause)}`)
/** `lookup` for `lookup.done`. */
const jobOf = (type: string) => type.replace(/\.(done|fail|each|after)(\..*)?$/, "")

function outcome(entry: Entry): string {
  const { kind, status, from, to, source, event, reason, cause } = entry
  if (kind === "start") return `starts in ${place(from, source)}${effects(entry)}`
  if (kind === "error") return `reports ${thrown(cause)}`
  if (kind === "pause") return `the last subscriber left${effects(entry)}`
  if (kind === "resume") return `a subscriber arrived${effects(entry)}`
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
  const how = by?.event ? `"${by.event.type}" had ended ${earlier(at - until, "before")}` : "had ended"
  return `it was sent from an earlier ${read.state}, which ${how}`
}

function outdated(scope: Scope, visit: Visit) {
  const by = visit.by?.event ? `"${visit.by.event.type}"` : "a stop"
  const since = visit.until === undefined ? "" : " " + ago(scope, visit.until)
  return `This view is out of date: ${by} ended its visit to ${visit.state}${since}, so its methods do nothing now.`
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
  if (regionsOf(source).length && inside.includes(" (")) return route + inside.slice(to!.state.length)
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
      region ? place(value as Snapshot, region) : show(value, 30),
    )
    return then === now ? `${key} ${now} again` : `${key} ${then} → ${now}`
  })
  if (keys.length > 3) parts.push(`${keys.length - 3} more`)
  return parts.length ? `: ${parts.join(", ")}` : ""
}

function effects({ starts, stops }: Pick<Entry, "starts" | "stops">) {
  const again = starts.filter((name) => stops.includes(name))
  const only = (list: readonly string[]) => list.filter((name) => !again.includes(name))
  return (
    [
      ["stops", only(stops)],
      ["restarts", again],
      ["starts", only(starts)],
    ] as const
  )
    .map(([verb, list]) => (list.length ? `, ${verb} ${names(list)}` : ""))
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
function goals(scope: Scope, event: string): string {
  const { state } = scope.read()
  const parts = sharers(scope, event).filter((part) => takesNow(part, event))
  if (parts.length) return parts.map((part) => `${part.name}: ${goals(part, event)}`).join(", ")
  const own = scope.model!.edges.filter((edge) => edge.from === state && edge.event === event)
  return names(own.map(({ kind, to }) => (kind === "stay" ? "stays" : to))).replaceAll(", ", " or ")
}

function takes(scope: Scope): Row[] {
  const { model } = scope
  const { state } = scope.read()
  if (!model) return []
  const internal = new Set<string>(model.internal)
  const events = model.edges.flatMap(({ from, event }) =>
    from === state && !internal.has(event) && takesNow(scope, event) ? [event] : [],
  )
  const rows = [...new Set(events)].map((event): Row => [event, "→ " + goals(scope, event)])
  return rows.length ? rows : [["nothing", `no event leaves ${state}`]]
}

const belongs = (plan: Exclude<Plan, { members: unknown }>, state: string) =>
  plan.keep ? plan.keep(state) : plan.state === state

/** A guard is the author's code, so quote it: its answer alone does not tell which field to fix. */
function guard(test: (data: unknown) => unknown, data: unknown) {
  const text = Function.prototype.toString.call(test).replace(/\s+/g, " ")
  const code = text.length > 100 || text.includes("[native code]") ? "" : `: ${text}`
  try {
    const passes = !!test(data)
    return { passes, says: `is ${passes}${code}` }
  } catch (cause) {
    return { passes: false, says: `throws ${thrown(cause)}${code}` }
  }
}

/** What can still move the actor, and what declared work does not run. */
function work(scope: Scope, prefix = ""): string[] {
  const waiting: Row[] = []
  const idle: Row[] = []
  collect(scope, { waiting, idle, prefix })
  return [...section("Waiting for", waiting), ...section("Not running", idle)]
}

function collect(scope: Scope, into: { waiting: Row[]; idle: Row[]; prefix: string }) {
  const { model, below } = scope
  if (!model) return
  const { state, data } = scope.read()
  const { waiting, idle, prefix } = into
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
        for (const child of live)
          waiting.push([prefix + label(child), `child, in ${place(child.read(), child)}`])
        if (live.length) continue
        const test = plan.when && guard(plan.when, data)
        if (test && !test.passes) idle.push([prefix + name, `child: its when ${test.says}`])
        else if (!plan.keys) idle.push([prefix + name, "child: it finished, or has not started yet"])
        else idle.push([prefix + name, "children: no key selects one, or they finished"])
      }
      continue
    }
    if (!belongs(plan, state)) continue
    const name = prefix + plan.name
    const job = [...scope.running.values()].find((entry) => entry.plan === plan)
    const next = replies(plan.name)
    if (job && !job.settled) {
      const spent = nowOf(scope) - job.since
      const due =
        plan.kind !== "timer"
          ? undefined
          : plan.ms !== undefined
            ? plan.ms - spent
            : Number(plan.key?.(data)) - nowOf(scope)
      const of = plan.kind === "timer" && plan.ms !== undefined ? ` of ${span(plan.ms)},` : ""
      waiting.push([
        name,
        due === undefined
          ? `${plan.kind} running for ${span(spent)}${next && ": " + next}`
          : `timer${of} due ${due < 0 ? `${span(-due)} ago` : `in ${span(due)}`}: ${next}`,
      ])
      continue
    }
    const test = plan.when && guard(plan.when, data)
    idle.push([
      name,
      job
        ? `${plan.kind}: it ${plan.kind === "timer" ? "fired" : "replied"} in this visit`
        : test && !test.passes
          ? `${plan.kind}: its when ${test.says}`
          : `${plan.kind}: it has not started`,
    ])
  }
  for (const { event, test } of model[runtime].rules?.get(state) ?? []) {
    const { passes, says } = guard(test, data)
    const but = passes ? ", but its branch declined" : ""
    idle.push([prefix + event, `automatic rule: its test ${says}${but}`])
  }
  for (const region of below)
    if (region.region && !region.over)
      collect(region, { waiting, idle, prefix: `${prefix}${region.name}.` })
}

/** The shortest list of events that leads to a state that takes this one. */
function route(model: Model, { from, event }: { from: string; event: string }): Arrow[] | undefined {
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

/** What an event would do now, branch by branch. Mappers are pure, so asking changes nothing. */
function forecast(scope: Scope, event: Event, given: boolean): string {
  const root = teller(scope)
  const { model, over } = root
  if (over === "stop")
    return `${headline(root)}\n\n"${event.type}" would be dropped, because the actor stopped.`
  if (!model) return `${headline(root)}\n\nWhat an event would do needs a development build.`
  const state = root.read()
  const lines: string[] = []
  const says = `"${event.type}"${event.data === undefined ? "" : " " + show(event.data, 40)}`
  if ((model.internal as readonly string[]).includes(event.type))
    lines.push(`Only the machine itself sends "${event.type}". When it does:`)
  let step: ReturnType<Model["attempt"]> & Path
  try {
    step = model.attempt(state, event)
  } catch (cause) {
    lines.push(`${says} would throw ${thrown(cause)}, and change nothing.`)
    lines.push(...branches(root, event))
    if (!given && event.data === undefined)
      lines.push(
        `No data was passed. If the event carries some, add it: explain(app, "${event.type}", data).`,
      )
    return [headline(root), lines.join("\n")].join("\n\n")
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
      `${says} would be accepted: ${movement(next)}${effects(consequences(root, { step, to, event }))}.`,
    )
    if (step.outputs.length)
      lines.push(`It would emit ${step.outputs.map((item) => show(item, 40)).join(", ")}.`)
  } else if (step.status === "refused") lines.push(`${says} would be refused: ${show(step.reason)}.`)
  else lines.push(...missing(root, event.type))
  if (step.status !== "ignored") lines.push(...branches(root, event))
  if (scope !== root) lines.push(...branches(scope, event))
  return [headline(root), lines.join("\n")].join("\n\n")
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
  return [`"${type}" would be ignored: no state takes it.${close ? ` Did you mean "${close}"?` : ""}`]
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
function branches(scope: Scope, event: Event): string[] {
  const { model } = scope
  if (!model) return []
  const { state, data, history } = scope.read()
  let targets: readonly Target[] | undefined
  const methods = model[bind]({ state, data }, { send: (_, routes) => void (targets = routes) })
  ;(methods as Record<string, (() => void) | undefined>)[event.type]?.()
  if (!targets || targets.length < 2) return []
  const rows: Row[] = []
  let decided = false
  for (const { to, map, resume } of targets) {
    const name = to === null ? "stay" : `to ${to}`
    let result = "not tried"
    if (!decided && resume !== undefined) {
      decided = history?.[resume]?.state === to
      result = decided ? "chosen: the group remembers it" : "skipped: the group remembers another state"
    } else if (!decided)
      try {
        const value = map?.(data, event.data)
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
    rows.push([`${rows.length + 1}. ${name}`, result])
  }
  return [`Branches of "${event.type}" in ${state}:`, table(rows)]
}

type Effects = Pick<Entry, "starts" | "stops">
type Commit = {
  readonly step: Path & { readonly kind: string }
  readonly to: Snapshot
  readonly event: Event
}

/** The work that a commit would stop and start, by the rules that the scheduler follows. */
function consequences(scope: Scope, commit: Commit): Effects {
  try {
    const parts = [
      ownEffects(scope, commit),
      ...regionsOf(scope).map((part) => regionEffects(part, commit)),
    ]
    return { starts: parts.flatMap(({ starts }) => starts), stops: parts.flatMap(({ stops }) => stops) }
  } catch {
    // A guard that throws would cancel the event. The live actor reports it better than a guess.
    return { starts: [], stops: [] }
  }
}

function regionEffects(part: Scope, { step, to, event }: Commit): Effects {
  const next = (to.data as Record<string, Snapshot | undefined> | undefined)?.[part.name!]
  const prefix = `${part.name}.`
  const named = ({ starts, stops }: Effects): Effects => ({
    starts: starts.map((name) => prefix + name),
    stops: stops.map((name) => prefix + name),
  })
  if (step.kind === "enter") {
    const jobs = part.model!.plans.filter(
      (plan) =>
        !("members" in plan) && next && belongs(plan, next.state) && plan.when?.(next.data) !== false,
    )
    const live = [...part.running.values()].filter(({ settled }) => !settled)
    return named({
      starts: jobs.map((plan) => (plan as { name: string }).name),
      stops: live.map(({ plan }) => plan.name),
    })
  }
  if (part.over || !next || next === part.read()) return { starts: [], stops: [] }
  const type = event.type.startsWith(prefix) ? event.type.slice(prefix.length) : event.type
  const own = { ...event, type }
  const moved = part.model!.attempt(part.read(), own)
  if (moved.status !== "accepted") return { starts: [], stops: [] }
  return named(consequences(part, { step: moved, to: next, event: own }))
}

function ownEffects(scope: Scope, { step, to, event }: Commit): Effects {
  const { model } = scope
  const over = teller(scope).over
  const starts: string[] = []
  const stops: string[] = []
  const from = scope.read()
  const path = step[trail]?.path ?? []
  const left = (keep: (state: string) => boolean) =>
    !keep(to.state) || path.some((edge) => !keep(edge.from))
  const jobs = [...scope.running.values()]
  for (const plan of model!.plans) {
    if (plan.kind === "parallel") continue
    if (plan.kind === "child") {
      const leaving = step.kind === "enter" && left(plan.keeps)
      const live = [...scope.below].filter(
        (child) => !child.region && plan.members.some(({ name }) => name === child.name),
      )
      const present = new Set(live.map(label))
      const stay = plan.from.has(to.state) && plan.when?.(to.data) !== false
      const keys = stay && plan.keys ? [...plan.keys(to.data)] : undefined
      const kept = keys && new Set(keys)
      for (const child of live)
        if (!stay || leaving || (kept && !kept.has(child.id as Key))) stops.push(label(child))
      if (!stay || over) continue
      const fresh = leaving || !plan.from.has(from.state) || plan.when?.(from.data) === false
      for (const { name } of plan.members)
        for (const id of keys ?? [undefined]) {
          const alive = present.has(label({ name, id }))
          if (fresh || (keys && !alive)) starts.push(label({ name, id }))
        }
      continue
    }
    const job = jobs.find((entry) => entry.plan === plan)
    const stay = belongs(plan, to.state) && plan.when?.(to.data) !== false
    const leaving =
      job &&
      (!stay ||
        (plan.keep ? left(plan.keep) : step.kind === "enter") ||
        (plan.kind === "timer" &&
          plan.debounce &&
          !(model!.internal as readonly string[]).includes(event.type)) ||
        !alike(plan.key?.(from.data), plan.key?.(to.data)))
    if (leaving && !job.settled) stops.push(plan.name)
    if (stay && !over && (!job || leaving)) starts.push(plan.name)
  }
  return { starts, stops }
}
/** A batch compares its list of ids by value. */
const alike = (a: unknown, b: unknown) =>
  Object.is(a, b) ||
  (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((id, i) => id === b[i]))

/** One send, and what happened to the actor since. */
function story(entry: Entry): string {
  const { source, event, at, read, status, from, to } = entry
  const path = pathOf(source)
  const lines = [
    `${path && path + ": "}${wrote(event!)}, ${ago(source, at)}`,
    to ? `Accepted: ${outcome(entry)}.` : `${capital(outcome(entry))}.`,
  ]
  if (status === "stale" && read) {
    const now = source.read()
    lines.push(`The actor was in ${place(from, source)} when it arrived.`)
    if (source.model && source.over !== "stop")
      lines.push(
        `Read the view again before you send: ${now.state} takes ${names(takes(source).map(([name]) => name!))}.`,
      )
  }
  if (status === "ignored" && source.model && !source.region) {
    const then = { ...source, read: () => from }
    lines.push(...missing(then, event!.type).slice(1))
  }
  if (!to && status !== "stale" && source.model && source.read() === from)
    lines.push(...branches(source, event!))
  const all = entriesOf(source)
  const after = all.slice(all.indexOf(entry) + 1)
  return [lines.join("\n"), ...history(source, after, "Since then"), `Now ${headline(source)}`].join(
    "\n\n",
  )
}

/** One thing that an actor did, as plain data. */
export type Recorded = {
  /** Milliseconds since the start of the recording. */
  readonly at: number
  /** The child that did it, from the root down. A keyed child adds its encoded key. */
  readonly in?: readonly (readonly [name: string, key?: string])[]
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
  /** The position before the first step, as `restore` takes it. */
  readonly start: Node
  readonly steps: readonly Recorded[]
  /** Older steps that the limit pushed out. */
  readonly dropped: number
}
export type Recorder = Recording & {
  /** Keep what was recorded and stop following the actor. */
  readonly stop: () => void
  readonly toJSON: () => Recording
}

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
    ...(cause !== undefined && { error: cause instanceof Error ? show(cause) : String(cause) }),
  }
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
  let scope = locate(target).scope?.log.root
  const own = !scope
  if (scope) scope.log.limit = Math.max(scope.log.limit, limit)
  else {
    const waitersOf = (live: object) => (live as { [observers]?: Set<Waiter> })[observers] ?? new Set()
    const { get, children } = target as { get?: () => Snapshot; children?: Handles }
    if (!get || !children || !(observers in target))
      invalid("Pass record an actor. Production builds cannot find it from a view")
    scope = follow(children, { get, waiters: waitersOf(target), limit, live: true })
    descend(children, scope, waitersOf)
  }
  const { log } = scope
  let frozen: Recording | undefined
  function read(): Recording {
    if (frozen) return frozen
    const [{ start, at }] = log.segments as [(typeof log.segments)[0]]
    const all = log.segments.flatMap(({ entries }) => entries)
    // The start already tells the first state.
    const steps = all.filter(({ kind, source }) => kind !== "start" || source.above)
    return { version: 1, start, steps: steps.map((entry) => recorded(entry, at)), dropped: log.dropped }
  }
  return {
    version: 1,
    get start() {
      return read().start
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
      frozen ??= read()
      if (own) log.closed = true
    },
  }
}
