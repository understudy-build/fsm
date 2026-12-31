import type { Plan } from "./activity.js"
import type { Shape } from "./author.js"
import { shape } from "./edge.js"
import { capital, code, jobOf, names } from "./facts.js"
import type { Target } from "./graph.js"
import { bind, runtime, type Snapshot } from "./model.js"
import { keeps } from "./schedule.js"
import { near, span, table } from "./show.js"
import type { RuntimeModel } from "./transition.js"

type Row = readonly string[]
type Job = Exclude<Plan, { members: unknown }>

/** What a machine does in each state, without running it. Name an event to see only that event. */
export function describe(model: RuntimeModel, event?: string): string {
  const titles = new Map<RuntimeModel, string[]>([[model, []]])
  for (const [part] of titles)
    for (const plan of part.plans)
      if ("members" in plan)
        for (const member of plan.members) {
          const inner = member.model as RuntimeModel
          titles.set(inner, [...(titles.get(inner) ?? []), `${partOf(plan)} ${member.name}`])
        }
  const parts: string[] = []
  for (const [part, title] of titles) {
    const states = part.states.flatMap((state) => {
      const all = rowsOf(part, state)
      const rows = all.filter(([name]) => !event || name === event || jobOf(name!) === event)
      if (!rows.length) return event ? [] : [`${state}\n  nothing leaves this state`]
      return `${state}\n${table(rows.map(([, ...cells]) => cells))}`
    })
    const starts = `${title.length ? names(title) + " starts" : "starts"} in ${(part.initial as Snapshot).state}.`
    if (!event || states.length) parts.push(capital(starts), ...states)
  }
  const models = [...titles.keys()]
  if (!parts.length) return absent(models, event!)
  return [...parts, ...rules(models, parts.join("\n"))].join("\n\n")
}
const partOf = ({ kind }: Plan) => (kind === "parallel" ? "region" : "child")

function absent(models: RuntimeModel[], event: string) {
  const internal = new Set(models.flatMap((model): readonly string[] => model.internal))
  const all = models.flatMap(({ edges }) => edges.map((edge) => edge.event))
  const close = near(
    event,
    all.filter((name) => !internal.has(name)),
  )
  return `No state takes "${event}".${close ? ` Did you mean "${close}"?` : ""}`
}

/** What holds for every machine, as far as this one can show it. */
function rules(models: RuntimeModel[], text: string) {
  const all = ["A state takes no event that it does not list."]
  if (/^ +(\S+ +)?1\. /m.test(text))
    all.push("Numbered branches are tried in order, until one takes the event.")
  if (models.some(({ plans }) => plans.some((plan) => plan.kind !== "parallel")))
    all.push(
      "Leaving a state, or entering it again, stops its work. Late replies and clicks from before do nothing.",
    )
  else all.push("After a state is left or entered again, clicks from before do nothing.")
  return [all.join("\n")]
}

/** The rows of one state. The first cell names the event that a row belongs to. */
function rowsOf(model: RuntimeModel, state: string): Row[] {
  const events = [
    ...new Set(model.edges.flatMap(({ from, event }) => (from === state ? [event] : []))),
  ]
  const internal = new Set<string>(model.internal)
  const jobs = model.plans.filter((plan) => plan.kind !== "parallel")
  const here = jobs.filter((plan) => plan.from.has(state))
  const own = new Set(
    here.flatMap((plan) => ("members" in plan ? plan.members.map(({ name }) => name) : plan.name)),
  )
  const moves = (event: string, title: string) =>
    routes(model, { state, event }).map((text, index): Row => [event, index ? "" : title, text])
  const replies = (name: string) =>
    events
      .filter((event) => internal.has(event) && event.startsWith(name + "."))
      .flatMap((event) => moves(event, "  " + event.slice(name.length + 1).replace(/^done\./, "")))
  return [
    ...events
      .filter(
        (event) => !internal.has(event) || ![...own].some((name) => event.startsWith(name + ".")),
      )
      .filter((event) => !regionReply(model, state, event))
      .flatMap((event) =>
        event.endsWith(".when") && internal.has(event)
          ? moves(event, jobOf(event)).map(([type, name, text], index): Row => [
              type!,
              name!,
              index ? text! : `automatic, as soon as ${ruleOf(model, { state, event })}: ${text}`,
            ])
          : moves(event, internal.has(event) ? `${event} (only the machine sends it)` : event),
      ),
    ...here.flatMap((plan): Row[] =>
      plan.kind === "child"
        ? plan.members.flatMap(({ name }) => [[name, name, childOf(plan)], ...replies(name)])
        : [[plan.name, plan.name, jobText(model, plan)], ...replies(plan.name)],
    ),
    ...regionsAt(model, state).map(({ name }): Row => [name, name, "region, starts on entry"]),
  ]
}

/** The regions of one state. Only its own rows know which plan it runs. */
function regionsAt(model: RuntimeModel, state: string) {
  const sites = model[runtime].children
  return model.plans.flatMap((plan) =>
    plan.kind === "parallel" ? plan.members.filter(({ name }) => sites?.get(name)?.has(state)) : [],
  )
}
/** A reply to work of a region. The region lists it itself. */
const regionReply = (model: RuntimeModel, state: string, event: string) =>
  regionsAt(model, state).some(({ name, model }) =>
    (model as RuntimeModel).internal.some((reply) => `${name}.${String(reply)}` === event),
  )

function ruleOf(model: RuntimeModel, { state, event }: { state: string; event: string }) {
  const rule = model[runtime].rules?.get(state)?.find((rule) => rule.event === event)
  return (rule && code(rule.test)) || "its test passes"
}

/** Where an event leads, one text for each branch. */
function routes(model: RuntimeModel, { state, event }: { state: string; event: string }): string[] {
  const taking = regionsAt(model, state).filter(({ model }) =>
    (model as RuntimeModel).edges.some((edge) => edge.event === event),
  )
  if (taking.length) return [`goes to the regions ${names(taking.map(({ name }) => name))}`]
  let targets: readonly Target[] | undefined
  const methods = model[bind]({ state } as Snapshot, { send: (_, found) => void (targets = found) })
  ;(methods as Record<string, () => void>)[event]?.()
  const list = targets ?? model.edges.filter((edge) => edge.from === state && edge.event === event)
  const past = targets?.find(({ resume }) => resume)?.resume
  if (past) return [`→ the last state of ${past}, or ${targets!.at(-1)!.to}`]
  const texts = [...new Set(list.map((target) => move(model, { from: state, target, event })))]
  return texts.length === 1 ? texts : texts.map((text, index) => `${index + 1}. ${text}`)
}

function move(
  model: RuntimeModel,
  { from, target, event }: { from: string; target: Target & { kind?: string }; event: string },
) {
  const { to, map } = target
  const stays = to === null || target.kind === "stay"
  const rows = (model as unknown as { [shape]: Map<string, { [shape]?: Shape }> })[shape]
  const name = to ?? from
  const fields = rows.get(name)?.[shape]
  const holds = fields
    ? !fields.discard && !fields.regions
    : target.carries !== false && model[runtime].inferred.has(name)
  const result = model.plans.some((plan) => plan.kind === "task" && plan.done === event)
  const child = model.plans.some((plan) => plan.kind === "child" && plan.replies.includes(event))
  const stores =
    holds && !map && target.kind === undefined
      ? [
          result
            ? "stores the task result"
            : child
              ? "keeps any data the child returns"
              : "stores the data of the event",
        ]
      : []
  if (stays) return [`stays in ${from}`, ...(map ? ["changes its data"] : stores)].join(", ")
  const next = model.plans.flatMap((plan) => {
    if (plan.kind === "parallel") return []
    if (plan.kind === "child")
      return plan.from.has(to) && !(keeps(plan, from) && from !== to)
        ? plan.members.map(({ name }) => name)
        : []
    return plan.from.has(to) && !keeps(plan, from) ? [plan.name] : []
  })
  const where = to === from ? `enters ${to} again` : `→ ${to}`
  return [
    where,
    ...stores,
    ...(next.length ? [`${to === from ? "restarts" : "starts"} ${names(next)}`] : []),
  ].join(", ")
}

function jobText(model: RuntimeModel, plan: Job): string {
  const { kind, group, key } = plan
  const when = plan.when ?? plan.needs?.when
  const begins = group ? `on entry to ${groupOf(model, plan.from) ?? "its group"}` : "on entry"
  const unless = when ? `, only while ${code(when) || "its when passes"}` : ""
  if (kind === "timer") {
    if (plan.debounce) return `timer, fires ${span(plan.ms!)} after the last event${unless}`
    if (plan.ms === undefined) return `timer, fires at the time in its data${unless}`
    const again = key ? `, and starts over when ${code(key) || "its key"} changes` : ""
    return `timer, fires ${span(plan.ms)} after ${begins.slice(3)}${again}${unless}`
  }
  const { input } = plan
  const word = kind === "watch" ? "stream" : "task"
  if (kind === "watch" && plan.keys)
    return `one stream for each of ${code(plan.keys) || "its keys"}${unless}`
  const from = input === undefined ? "" : ` with "${input}"`
  const again = follows(plan)
    ? `, and starts over when "${input}" changes`
    : key
      ? `, and starts over when ${code(key) || "its key"} changes`
      : ""
  return `${word}, starts ${begins}${from}${again}${unless}`
}
/** Work without a key of its own starts over with its input. */
function follows({ key, input }: Exclude<Job, { kind: "timer" }>) {
  const value = {}
  try {
    return input !== undefined && key?.({ [input]: value }) === value
  } catch {
    return false
  }
}

function groupOf(model: RuntimeModel, from: ReadonlySet<string>) {
  const groups = (model as { groups?: Record<string, { names: readonly string[] }> }).groups ?? {}
  return Object.keys(groups).find((name) =>
    model.states.every((state) => groups[name]!.names.includes(state) === from.has(state)),
  )
}

function childOf(plan: Extract<Plan, { kind: "child" }>) {
  const unless = plan.when ? `, only while ${code(plan.when) || "its when passes"}` : ""
  return plan.keys
    ? `child machines, one for each key of the data${unless}`
    : `child machine, starts on entry${unless}`
}
