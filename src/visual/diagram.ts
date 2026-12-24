import {
  arrow,
  curve,
  drawing,
  element,
  group,
  path,
  text,
  type Mark,
  type Point,
} from "@understudy-build/figure"

import type { Job } from "../facts.js"
import { clip, type Card, type Item } from "./cards.js"
import { leads, lineAt, size, type Layout, type Pill, type Placed, type Wire } from "./layout.js"

/** A card, or one of its lines. */
export type Spot = { readonly card: string; readonly item?: string }
export const spotId = ({ card, item }: Spot) =>
  JSON.stringify(item === undefined ? [card] : [card, item])

export type Look = {
  readonly label: string
  readonly zoom: number
  readonly active?: string | undefined
  /** The step that led to the moment on screen. */
  readonly taken?:
    | { readonly from: string; readonly event: string; readonly to: string }
    | undefined
  readonly picked?: Spot | undefined
  readonly hovered?: Spot | undefined
  /** Whether an event can be sent from here, which sets the others back. */
  readonly sends: boolean
  /** Which spot the Tab key reaches. */
  readonly focus: string
  /** The work of the active state, by name. */
  readonly jobs: ReadonlyMap<string, Job>
  /** What the compiler says about a spot. */
  readonly fault: (spot: Spot) => string | undefined
  /** The card that a dragged wire would end on, and where the pointer is. */
  readonly drag?:
    | { readonly from: Spot; readonly over?: string | undefined; readonly at: Point }
    | undefined
}

export const glyphs: Record<Job["kind"], string> = {
  task: "↻",
  timer: "◷",
  watch: "≈",
  child: "◫",
  region: "▥",
  rule: "ƒ",
}

const same = (a: Spot | undefined, b: Spot) => !!a && spotId(a) === spotId(b)
const classes = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ")
const write = (
  value: string,
  [x, y]: Point,
  { name, end }: { name?: string; end?: boolean } = {},
) =>
  text(value, {
    at: [x, y],
    attrs: { "text-anchor": end ? "end" : "start", ...(name && { class: name }) },
  })

export function diagram(layout: Layout, look: Look): Mark {
  const boxes = new Map(layout.cards.map((placed) => [placed.card.id, placed]))
  const live = new Set(
    layout.cards.flatMap(({ card }) =>
      card.id === look.active || (card.shared && holds(layout, card, look.active)) ? [card.id] : [],
    ),
  )
  const strength = (wire: Wire) => {
    const spot = { card: wire.from, item: wire.event }
    if (same(look.picked, spot) || same(look.hovered, spot)) return 3
    const { taken } = look
    const led = taken && (wire.to === undefined || taken.to === wire.to)
    if (led && taken.event === wire.event && comes(wire.from, taken.from)) return 2
    return live.has(wire.from) ? 1 : 0
  }
  function comes(from: string, state: string) {
    const card = boxes.get(from)?.card
    return from === state || (!!card?.shared && holds(layout, card, state))
  }
  const wires = layout.wires
    .map((wire) => ({ wire, level: strength(wire) }))
    .sort((a, b) => a.level - b.level)
  return drawing(
    {
      viewBox: [0, 0, layout.width, layout.height],
      label: look.label,
      attrs: {
        role: "group",
        class: classes("diagram", look.sends && "sends"),
        width: layout.width * look.zoom,
        height: layout.height * look.zoom,
      },
    },
    [
      ...layout.frames.map(({ name, x, y, width, height }) =>
        group(
          [
            element("rect", { attrs: { x, y, width, height, rx: 10 } }),
            write(clip(name), [x + 10, y + 11]),
          ],
          { class: "frame", "aria-hidden": "true", "data-key": "frame " + name },
        ),
      ),
      ...wires.map(({ wire, level }) => line(wire, level)),
      ...layout.cards.map((placed) => card(placed, look, live.has(placed.card.id))),
      ...layout.pills.map((placed) =>
        pill(placed, look, {
          live: live.has(placed.card.id),
          taken: look.taken?.event === placed.item.event && comes(placed.card.id, look.taken!.from),
        }),
      ),
      ...(look.drag ? [ghost(layout, look.drag)] : []),
    ],
  )
}

/** A state that a card of shared events speaks for. */
function holds(layout: Layout, { group }: Card, state: string | undefined): boolean {
  let at = layout.cards.find(({ card }) => card.id === state)?.card.group
  while (at !== undefined && at !== group)
    at = layout.cards.find(({ card }) => card.shared && card.id === at)?.card.group
  return at !== undefined && at === group
}

function line({ from, event, to, points }: Wire, level: number): Mark {
  const way = curve(points, { fillet: 6, fit: true, open: true })
  const attrs = {
    class: classes("wire", ["", "near", "taken", "picked"][level]),
    "aria-hidden": "true",
    "data-key": "wire " + JSON.stringify([from, event, to]),
  }
  return to === undefined ? path(way, { attrs }) : arrow(way, { attrs })
}

function card({ card, x, y, width, height }: Placed, look: Look, live: boolean): Mark {
  const { id, title, items, shared } = card
  const active = id === look.active
  const fault = look.fault({ card: id })
  const spot = { card: id }
  const said = [
    shared ? `Events of any state in ${id}` : `State ${id}`,
    ...(active ? ["active"] : []),
    ...(fault ? [`problem: ${fault}`] : []),
  ].join(", ")
  return group(
    [
      element("rect", { attrs: { x, y, width, height, rx: 7, class: "body" } }),
      button(spot, look, {
        said,
        box: { x, y, width, height: size.head },
        marks: [
          write(clip(title), [x + size.pad, y + size.head / 2], { name: "title" }),
          ...(active
            ? [
                write("active", [x + width - size.pad, y + size.head / 2], {
                  name: "tag",
                  end: true,
                }),
              ]
            : []),
          ...(fault
            ? [write("!", [x + width - size.pad, y + size.head / 2], { name: "fault", end: true })]
            : []),
        ],
      }),
      ...items
        .filter((item) => !leads(item))
        .map((item, i) => {
          const at = { x, y: y + lineAt(i) - size.row / 2, width, height: size.row }
          const { said, name, marks } = event({ card, item }, look, { at, live })
          const taken = look.taken?.event === item.event && (shared || look.taken?.from === id)
          return button({ card: id, item: item.key }, look, {
            said,
            box: at,
            name: classes(live && item.event !== undefined && "ready", taken && "taken", name),
            marks,
          })
        }),
    ],
    {
      role: "group",
      "aria-label": shared ? `Any state in ${id}` : id,
      class: classes(
        "card",
        active && "active",
        shared && "shared",
        look.drag?.over === id && "over",
      ),
      "data-key": "card " + id,
      "data-card": id,
    },
  )
}

function pill(
  { card, item, x, y, width, height }: Pill,
  look: Look,
  { live, taken }: { live: boolean; taken: boolean },
): Mark {
  const at = { x, y, width, height }
  const { said, name, marks } = event({ card, item }, look, { at, live })
  const spot = { card: card.id, item: item.key }
  return button(spot, look, {
    said,
    box: at,
    name: classes("pill", live && "ready", taken && "taken", name),
    marks,
    round: height / 2,
  })
}

type Box = { x: number; y: number; width: number; height: number }
/** What an event or a job shows, on its arrow or in the card of its state. */
function event(
  { card, item }: { card: Card; item: Item },
  look: Look,
  { at: { x, y, width, height }, live }: { at: Box; live: boolean },
) {
  const { key, label, kind, work, to, lost, again, stays } = item
  const job = live && work !== undefined ? look.jobs.get(work) : undefined
  const fault = look.fault({ card: card.id, item: key })
  const middle = y + height / 2
  const start = x + size.pad + (kind ? size.letter * 2 : 0)
  const missing = lost.length ? "→ " + clip(lost.join(" ")) : ""
  const note = [missing, fault && "!"].filter(Boolean).join(" ") || (job ? status(job) : "")
  const loops = again ? "↺" : stays ? "·" : ""
  const goes = [...to, ...lost.map((name) => `${name}, which does not exist`)]
  const said = [
    item.event ?? label,
    ...(kind && !job ? [kind === "rule" ? "automatic" : kind] : []),
    ...(goes.length ? [`leads to ${goes.join(" or ")}`] : []),
    ...(again ? ["enters this state again"] : []),
    ...(stays ? ["stays"] : []),
    ...(job ? [job.says] : []),
    ...(fault ? [`problem: ${fault}`] : []),
  ].join(", ")
  return {
    said,
    name: classes(lost.length > 0 && "lost", job && !job.live && "idle"),
    marks: [
      ...(kind ? [write(glyphs[kind], [x + size.pad, middle], { name: "glyph" })] : []),
      write(clip(label) + (loops && " " + loops), [start, middle]),
      ...(note
        ? [
            write(note, [x + width - size.pad, middle], {
              name: fault || lost.length ? "fault" : "note",
              end: true,
            }),
          ]
        : []),
    ],
  }
}

function status({ live, due }: Job) {
  if (!live) return "off"
  return due === undefined ? "runs" : due < 0 ? "due" : brief(due)
}
/** A countdown keeps its width, so nothing moves while it runs. */
const brief = (ms: number) =>
  ms < 10_000
    ? `${(ms / 1000).toFixed(1)} s`
    : ms < 100_000
      ? `${Math.round(ms / 1000)} s`
      : `${Math.round(ms / 60_000)} min`

function button(
  spot: Spot,
  look: Look,
  {
    said,
    box: { x, y, width, height },
    marks,
    name,
    round,
  }: { said: string; box: Box; marks: readonly Mark[]; name?: string; round?: number },
): Mark {
  const id = spotId(spot)
  const inset = round === undefined ? 3 : 0
  return group(
    [
      element("rect", {
        attrs: {
          x: x + inset,
          y: y + inset / 2,
          width: width - inset * 2,
          height: height - inset,
          rx: round ?? 4,
          class: "hit",
        },
      }),
      ...marks,
    ],
    {
      role: "button",
      tabindex: look.focus === id ? 0 : -1,
      "aria-label": said,
      "aria-pressed": String(same(look.picked, spot)),
      class: classes(spot.item === undefined ? "head" : "row", name),
      "data-key": id,
      "data-spot": id,
    },
  )
}

/** The arrow under the pointer, from the event that it moves. */
function ghost({ cards, pills }: Layout, { from, at }: NonNullable<Look["drag"]>): Mark {
  const own = pills.find(
    ({ card, item }) => spotId({ card: card.id, item: item.key }) === spotId(from),
  )
  const box = own ?? cards.find(({ card }) => card.id === from.card)
  if (!box) return group([])
  const side = at[0] > box.x + box.width / 2 ? box.x + box.width : box.x
  return arrow([side, box.y + size.pill / 2], {
    to: at,
    attrs: { class: "wire picked ghost", "aria-hidden": "true", "data-key": "ghost" },
  })
}
