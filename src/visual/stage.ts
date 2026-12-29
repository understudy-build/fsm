import type { Point } from "@understudy-build/figure"
import { toPoint } from "@understudy-build/figure/dom"

import { jobs, outline, pathOf, regionsOf, type Job } from "../facts.js"
import type { Entry, Scope } from "../journal.js"
import type { Card } from "./cards.js"
import { diagram, spotId, type Look, type Spot } from "./diagram.js"
import { draw, h, type Drawn } from "./dom.js"
import { faultOf } from "./forms.js"
import type { Edit, Graph } from "./graph.js"
import { arranged, type Layout } from "./layout.js"
import type { Mode } from "./mode.js"
import { scopeAt, taken, type Picked } from "./moment.js"
import { moves, type Move } from "./simulation.js"

type Hands = {
  readonly root: ShadowRoot
  readonly body: HTMLElement
  /** What the panel shows now. */
  readonly sight: () => {
    readonly chosen: Scope | undefined
    readonly at: Entry | undefined
    readonly picked: Picked | undefined
    readonly mode: Mode
  }
  readonly nameOf: (scope: Scope) => string
  readonly pick: (picked: Picked | undefined, notice?: string) => void
  readonly send: (move: Move) => void
  readonly change: (edit: Edit) => void
  readonly render: () => void
  readonly later: () => void
}
type View = {
  readonly path: string
  readonly name: string
  readonly graph: Graph
  readonly cards: readonly Card[]
  readonly layout: Layout
  readonly look: Look
}

/** The diagrams of the actor on screen, and what a pointer or a key does in them. */
export function stages({ root, body, sight, nameOf, pick, send, change, render, later }: Hands) {
  let hovered: Picked | undefined
  let dragged:
    | { from: Picked; start: Point; at: Point; over?: string | undefined; moved: boolean }
    | undefined
  let zoom: number | undefined
  const focus = new Map<string, string>()
  const draftNow = () => {
    const { mode } = sight()
    return mode.kind === "Edit" ? mode.desk.draft : undefined
  }

  function stage(now: Scope | undefined): Drawn {
    const { chosen } = sight()
    const views = now ? viewsOf(now) : []
    return h(
      "div",
      {
        class: "stage",
        onclick: (event: MouseEvent) => {
          const found = spotAt(event.target)
          if (dragged?.moved) return
          if (found) focus.set(found.path, spotId(found.spot))
          press(found, now)
        },
        onkeydown: (event: KeyboardEvent) => travel(event, { views, now }),
        onpointerover: (event: PointerEvent) => {
          const found = spotAt(event.target)
          if (JSON.stringify(found) === JSON.stringify(hovered)) return
          hovered = found
          later()
        },
        onpointerleave: () => {
          hovered = undefined
          later()
        },
        onpointerdown: grab,
        onpointermove: drag,
        onpointerup: () => drop(views),
        onpointercancel: () => {
          dragged = undefined
          render()
        },
      },
      [
        ...(chosen && !now
          ? [h("p", { class: "empty" }, `${nameOf(chosen)} did not run at this step.`)]
          : []),
        ...(now && !views.length
          ? [
              h(
                "p",
                { class: "empty" },
                "The diagram needs a development build. The steps and the data are complete.",
              ),
            ]
          : []),
        h(
          "div",
          { class: "views" },
          views.map((view) =>
            h("div", { class: "view", "data-path": view.path, "data-key": view.path }, [
              views.length > 1 && h("h2", {}, view.name),
              draw(diagram(view.layout, view.look)),
            ]),
          ),
        ),
      ],
    )
  }
  function scale(by: number | undefined) {
    zoom = by === undefined ? undefined : Math.min(3, Math.max(0.2, scaleOf() * by))
    render()
  }
  let widest = 1
  function scaleOf() {
    if (zoom !== undefined) return zoom
    const room = body.querySelector(".stage")?.clientWidth ?? 0
    // Text that is too small to read helps nobody, so a wide diagram scrolls.
    return room ? Math.min(1, Math.max(0.8, (room - 24) / widest)) : 1
  }

  function viewsOf(now: Scope): View[] {
    const { chosen, at, picked, mode } = sight()
    const editing = mode.kind === "Edit" && mode
    // A region moves with its parent, so they share the screen until one of them is edited.
    const regions = editing ? [] : regionsOf(now).filter(({ over }) => !over)
    // A machine of one state only holds its regions, so they come first.
    const scopes = now.model?.states.length === 1 ? [...regions, now] : [now, ...regions]
    const drawn = scopes.flatMap((scope) => {
      if (!scope.model) return []
      const draft = editing ? editing.desk.draft : undefined
      const made = draft
        ? arranged(draft, () => [draft.graph, draft.source])
        : arranged(scope.model, () => [outline(scope.model!)])
      return [{ scope, draft, ...made }]
    })
    widest = Math.max(1, ...drawn.map(({ layout }) => layout.width))
    const ratio = scaleOf()
    return drawn.map(({ scope, draft, graph, cards, layout }) => {
      const path = pathOf(scope)
      const own = (pick: Picked | undefined) => (pick?.path === path ? pick.spot : undefined)
      const { state } = scope.read()
      const work = new Map<string, Job>()
      for (const job of jobs(scope)) {
        const name = job.name.replace(/\[.*$/, "")
        if (!work.has(name)) work.set(name, job)
      }
      const known = focus.get(path)
      const spots = cards.flatMap(spotsOf).map(spotId)
      const from = dragged && own(dragged.from)
      const look: Look = {
        label: `Diagram of ${nameOf(chosen!)}${scope.region ? `, region ${scope.name}` : ""}`,
        zoom: ratio,
        // An edit is about the machine, whatever state the app is in.
        active: editing || scope.over === "stop" ? undefined : state,
        taken: editing ? undefined : taken(scope, { chosen: chosen!, at }),
        picked: own(picked),
        hovered: own(hovered),
        focus: known !== undefined && spots.includes(known) ? known : spotId({ card: state }),
        jobs: editing || scope.over ? new Map() : work,
        sends: mode.kind === "Simulate",
        fault: (spot) => (draft && faultOf(draft, spot)?.message) ?? undefined,
        ...(from && dragged!.moved && { drag: { from, over: dragged!.over, at: dragged!.at } }),
      }
      return {
        path,
        name: scope.region ? `Region ${scope.name}` : nameOf(chosen!),
        graph,
        cards,
        layout,
        look,
      }
    })
  }

  function spotAt(target: EventTarget | null): Picked | undefined {
    const found = target instanceof Element ? target.closest("[data-spot]") : null
    const path = found?.closest("[data-path]")?.getAttribute("data-path")
    if (!found || path === null || path === undefined) return undefined
    const [card, item] = JSON.parse(found.getAttribute("data-spot")!) as [string, string?]
    return { path, spot: { card, ...(item !== undefined && { item }) } }
  }

  /** In a simulation, pressing an event sends it. Anything else is picked, to read about it. */
  function press(found: Picked | undefined, now: Scope | undefined) {
    const { mode, picked } = sight()
    const scope = mode.kind === "Simulate" && found && now && scopeAt(now, found.path)
    const type = found?.spot.item
    if (scope && scope.model && type !== undefined) {
      const known = moves(now!).find((item) => item.scope === scope && item.type === type)
      const edge = scope.model.edges.find(({ event }) => event === type)
      const internal = (scope.model.internal as readonly string[]).includes(type) || edge?.automatic
      // The state does not take this one, and the history says so.
      if (known || (edge && !internal)) return send(known ?? { scope, type, to: "" })
    }
    pick(found && picked && samePick(found, picked) ? undefined : found)
  }

  /** Arrow keys move between lines and follow wires, so the Tab key leaves the diagram at once. */
  function travel(
    event: KeyboardEvent,
    { views, now }: { views: readonly View[]; now: Scope | undefined },
  ) {
    const found = spotAt(event.target)
    const view = views.find(({ path }) => path === found?.path)
    if (!found || !view) return
    const { spot, path } = found
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      return press(found, now)
    }
    const all = view.cards.flatMap(spotsOf)
    const index = all.findIndex((other) => spotId(other) === spotId(spot))
    const item = view.cards
      .find(({ id }) => id === spot.card)
      ?.items.find(({ key }) => key === spot.item)
    const moves: Record<string, () => Spot | undefined> = {
      ArrowDown: () => all[index + 1],
      ArrowUp: () => all[index - 1],
      Home: () => all[0],
      End: () => all.at(-1),
      ArrowRight: () => (item ? item.to.slice(0, 1).map((card) => ({ card }))[0] : all[index + 1]),
      ArrowLeft: () => {
        if (spot.item !== undefined) return { card: spot.card }
        const wire = view.layout.wires.find(({ to }) => to === spot.card)
        return wire && { card: wire.from, item: wire.event }
      },
    }
    const next = moves[event.key]?.()
    if (!next) return
    event.preventDefault()
    focus.set(path, spotId(next))
    render()
    for (const node of body.querySelectorAll<SVGElement>("[data-spot]")) {
      const here = spotAt(node)
      if (here && samePick(here, { path, spot: next })) node.focus()
    }
  }

  function grab(event: PointerEvent) {
    const found = spotAt(event.target)
    if (event.button !== 0 || found?.spot.item === undefined || !draftNow()) return
    const start: Point = [event.clientX, event.clientY]
    dragged = { from: found, start, at: start, moved: false }
  }
  function drag(event: PointerEvent) {
    if (!dragged) return
    const { start, from } = dragged
    if (!dragged.moved) {
      if (Math.hypot(event.clientX - start[0], event.clientY - start[1]) < 5) return
      ;(event.currentTarget as Element).setPointerCapture(event.pointerId)
    }
    const svg = body.querySelector<SVGSVGElement>(".view svg")!
    const card = root
      .elementsFromPoint(event.clientX, event.clientY)
      .map((node) => node.closest("[data-card]"))
      .find(Boolean)
      ?.getAttribute("data-card")
    const over = draftNow()?.graph.states.find((state) => state === card)
    dragged = { from, start, over, at: toPoint(event, svg), moved: true }
    later()
  }
  function drop(views: readonly View[]) {
    const last = dragged
    // The click that follows a drag still has to see that it was one.
    setTimeout(() => {
      dragged = undefined
      later()
    })
    if (!last?.moved || !last.over || sight().mode.kind !== "Edit") return
    const { card, item } = last.from.spot
    const event = item!
    const line = views[0]?.cards
      .find(({ id }) => id === card)
      ?.items.find(({ key }) => key === event)
    const ends = [...(line?.to ?? []), ...(line?.lost ?? [])]
    const [to] = ends
    const why = to !== undefined && draftNow()?.source.rows[card]?.events[event]?.pinned[to]
    if (ends.length !== 1)
      pick(
        last.from,
        `${event} has ${ends.length || "no"} destinations. Choose which one to move on the left.`,
      )
    else if (why) pick(last.from, why + ".")
    else if (to === last.over) pick(last.from)
    else change({ kind: "retarget event", from: card, event, to: to!, next: last.over })
  }

  return {
    stage,
    scale,
    get dragging() {
      return !!dragged
    },
    /** Another actor is on screen. */
    reset() {
      zoom = hovered = undefined
    },
  }
}

const spotsOf = ({ id, items }: Card): Spot[] => [
  { card: id },
  ...items.map(({ key }) => ({ card: id, item: key })),
]
const samePick = (a: Picked, b: Picked) => a.path === b.path && spotId(a.spot) === spotId(b.spot)
