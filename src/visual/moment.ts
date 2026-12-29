import {
  capital,
  forecast,
  jobs,
  outcome,
  outline,
  pathOf,
  rewind,
  stepsOf,
  tell,
  wrote,
  type Line,
} from "../facts.js"
import { label, teller, type Entry, type Scope } from "../journal.js"
import type { Snapshot } from "../model.js"
import type { Look, Spot } from "./diagram.js"
import { h, type Drawn } from "./dom.js"
import { arranged } from "./layout.js"

/** The actor and the step that a reader looks at. Without a step, it is the live actor. */
export type Moment = { readonly chosen: Scope; readonly at: Entry | undefined }
/** A place in one of the diagrams on screen. */
export type Picked = { readonly path: string; readonly spot: Spot }

/** The same actor in the tree of another moment. */
export function find(tree: Scope, scope: Scope): Scope | undefined {
  if (!scope.above) return tree
  const above = find(tree, scope.above)
  return above && [...above.below].find((item) => label(item) === label(scope))
}
const samePlace = (a: Scope, b: Scope): boolean =>
  a.above && b.above ? label(a) === label(b) && samePlace(a.above, b.above) : !a.above && !b.above

/** The path of an actor below another one. */
export function relative(scope: Scope, above: Scope) {
  const whole = pathOf(scope)
  const prefix = pathOf(above)
  return prefix && whole.startsWith(prefix) ? whole.slice(prefix.length + 3) : whole
}

/** An actor or a region below another one. */
export const scopeAt = (now: Scope, path: string): Scope | undefined =>
  pathOf(now) === path
    ? now
    : [...now.below].map((below) => scopeAt(below, path)).find((found) => found !== undefined)

export function taken(scope: Scope, { at, chosen }: Moment): Look["taken"] {
  const owner = teller(scope)
  const all = stepsOf(chosen)
  const past = at ? all.slice(0, all.indexOf(at) + 1) : all
  const last = [...past].reverse().find((entry) => !!entry.to && samePlace(entry.source, owner))
  if (!last?.event) return undefined
  const { event, from, rules } = last
  const landed = rules?.length ? rules[0]!.from : last.to!.state
  if (!scope.region) return { from: from.state, event: event.type, to: landed }
  const part = (whole: Snapshot) =>
    (whole.data as Record<string, Snapshot | undefined> | undefined)?.[scope.name!]
  const [before, after] = [part(from), part(last.to!)]
  if (!before || !after || before === after) return undefined
  const { type } = event
  const prefix = scope.name + "."
  return {
    from: before.state,
    event: type.startsWith(prefix) ? type.slice(prefix.length) : type,
    to: after.state,
  }
}

export function why(entry: Entry, { chosen }: Moment): Drawn[] {
  const { event, source } = entry
  const path = entry.source === chosen ? "" : pathOf(source) + ": "
  if (entry.kind !== "step") return [h("p", {}, `${path}${capital(outcome(entry))}.`)]
  const all = stepsOf(source)
  const before = all[all.indexOf(entry) - 1]
  const then = before && find(rewind(source.log.root, before), source)
  return [h("p", { class: "event" }, path + wrote(event!)), ...says(tell(entry, then))]
}
const says = (lines: readonly Line[]) =>
  lines.map((line) =>
    typeof line === "string"
      ? h("p", {}, line)
      : h("div", {}, [
          h("p", {}, `Branches of ${line.event} in ${line.state}:`),
          h(
            "ol",
            { class: "branches" },
            line.rows.map(({ name, result }) => h("li", {}, `${name}: ${result}`)),
          ),
        ]),
  )

export function work(now: Scope): Drawn[] {
  const all = jobs(now)
  const part = (title: string, live: boolean) => {
    const rows = all.filter((job) => job.live === live)
    if (!rows.length) return []
    return [
      h("h2", {}, title),
      h(
        "dl",
        {},
        rows.flatMap(({ name, says }) => [h("dt", {}, name), h("dd", {}, says)]),
      ),
    ]
  }
  return [...part("Waiting for", true), ...part("Not running", false)]
}

/** What the picked event would do at the moment on screen, or what leads to the picked state. */
export function forecasted(
  now: Scope,
  { at, picked: { path, spot } }: { at: Entry | undefined; picked: Picked },
): Drawn[] | undefined {
  const scope = scopeAt(now, path)
  if (!scope?.model) return undefined
  const { graph, cards } = arranged(scope.model, () => [outline(scope.model!)])
  const card = cards.find(({ id }) => id === spot.card)
  if (!card) return undefined
  if (spot.item === undefined) {
    const inside = graph.groups[card.id] ?? [card.id]
    const ways = graph.edges.filter(({ to, from }) => inside.includes(to) && !inside.includes(from))
    const list = [...new Set(ways.map(({ from, event }) => `${event} in ${from}`))]
    return [
      h("h2", {}, card.id),
      h("p", {}, list.length ? "Events that lead here:" : "No event of another state leads here."),
      h(
        "ul",
        {},
        list.map((text) => h("li", {}, text)),
      ),
    ]
  }
  const item = card.items.find(({ key }) => key === spot.item)
  if (!item?.event) return undefined
  const name = scope.region && item.kind ? `${scope.name}.${item.event}` : item.event
  return [
    h("h2", {}, item.event),
    h("p", { class: "ask" }, at ? "Sent after this step:" : "Sent now:"),
    ...says(forecast(scope, { type: name })),
  ]
}
