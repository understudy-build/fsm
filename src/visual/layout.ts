import type { Point } from "@understudy-build/figure"

import { around, by, cards, clip, type Card, type Item } from "./cards.js"
import type { Graph, Source } from "./graph.js"

export type Box = {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
export type Placed = Box & { readonly card: Card }
/** An event that leads somewhere. It stands on its arrow. */
export type Pill = Placed & { readonly item: Item }
export type Frame = Box & { readonly name: string }
export type Wire = {
  readonly from: string
  readonly event: string
  /** Absent on the way from a state to its event. */
  readonly to?: string
  readonly points: readonly Point[]
}
export type Layout = {
  readonly cards: readonly Placed[]
  readonly pills: readonly Pill[]
  readonly frames: readonly Frame[]
  readonly wires: readonly Wire[]
  readonly width: number
  readonly height: number
}

/** The size of text and of what holds it. The font is monospace, so a length is a width. */
export const size = { letter: 7.25, head: 30, row: 22, foot: 6, pad: 10, pill: 24 } as const
const gap = { card: 14, lane: 8, side: 11, frame: 14, title: 20 } as const

/** An event without a destination stays in the card of its state. */
export const leads = ({ to, lost }: Item) => to.length + lost.length > 0

/** What a line shows after its label, as a number of letters. */
const room = ({ label, kind, again, stays, lost }: Item) =>
  clip(label).length +
  (kind ? 2 : 0) +
  (again || stays ? 3 : 0) +
  (kind ? 8 : 0) +
  clip(lost.join(" ")).length +
  (lost.length ? 3 : 0)
const wide = (letters: number) => Math.ceil(letters * size.letter) + size.pad * 2
const inner = ({ items }: Card) => items.filter((item) => !leads(item))
const widthOf = (card: Card) =>
  wide(Math.max(clip(card.title).length + 9, 12, ...inner(card).map(room)))
const heightOf = (card: Card) => {
  const { length } = inner(card)
  return size.head + (length ? length * size.row + size.foot : 0)
}
/** The middle of a line, from the top of its card. */
export const lineAt = (index: number) => size.head + (index + 0.5) * size.row

type Node = {
  readonly id: string
  /** States stand in even columns, and the events between them in odd ones. */
  readonly layer: number
  readonly group: string | undefined
  readonly width: number
  readonly height: number
  /** Where wires meet it, from the top. */
  readonly port: number
  readonly near: Set<Node>
  /** The sides where wires arrive, and where they leave. */
  readonly into: Set<Side>
  readonly out: Set<Side>
  y: number
}
type Side = "left" | "right"
/** Every wire to one state from one side. They arrive as one line. */
type Net = {
  readonly to: Node
  readonly forward: boolean
  readonly sources: Node[]
  /** The gaps in the columns that it crosses. */
  readonly passes: Map<number, Node>
}
/** The wires from one state to its events on one side. They leave as one line. */
type Fan = { readonly from: Node; readonly side: Side; readonly pills: Node[] }
type Bundle = Net | Fan

const node = (
  part: Pick<Node, "id" | "layer" | "group" | "height" | "port"> & { width?: number },
): Node => ({ width: 0, near: new Set(), into: new Set(), out: new Set(), y: 0, ...part })
/** A side where wires both arrive and leave keeps them apart. */
const into = ({ y, port, out }: Node, side: Side) => y + port - (out.has(side) ? 5 : 0)
const out = ({ y, port, into }: Node, side: Side) => y + port + (into.has(side) ? 5 : 0)

/**
 * Columns go by the number of events from the start. A wire leaves on the side it goes to, runs
 * between the cards, and turns only between columns, so a reader can follow it.
 */
export function layout(graph: Graph, list: readonly Card[]): Layout {
  const layers = layersOf(graph)
  const layerOf = (id: string) =>
    2 * (layers.get(id) ?? Math.min(...graph.groups[id]!.map((state) => layers.get(state)!)))
  const nodes = new Map(
    list.map((card): [string, Node] => [
      card.id,
      node({
        id: card.id,
        layer: layerOf(card.id),
        group: card.group,
        width: widthOf(card),
        height: heightOf(card),
        port: size.head / 2,
      }),
    ]),
  )
  const members = (id: string) => graph.groups[id] ?? [id]
  const pills = list.flatMap((card) =>
    card.items.filter(leads).map((item) => {
      const { layer } = nodes.get(card.id)!
      const back = item.to.length > 0 && item.to.every((to) => nodes.get(to)!.layer < layer)
      return {
        card,
        item,
        node: node({
          id: JSON.stringify([card.id, item.key]),
          layer: back ? layer - 1 : layer + 1,
          group: around(graph, [...members(card.id), ...item.to]),
          width: wide(room(item)) + 4,
          height: size.head,
          port: size.head / 2,
        }),
      }
    }),
  )
  const fans = by(pills, ({ card, node }) =>
    JSON.stringify([card.id, node.layer > nodes.get(card.id)!.layer]),
  )
  const spread = [...fans.values()].map((group): Fan => {
    const from = nodes.get(group[0]!.card.id)!
    const side = group[0]!.node.layer > from.layer ? "right" : "left"
    from.out.add(side)
    for (const { node } of group) {
      node.into.add(side === "right" ? "left" : "right")
      link(from, node)
    }
    return { from, side, pills: group.map(({ node }) => node) }
  })
  const nets = netsOf(pills, nodes)
  const all = [
    ...nodes.values(),
    ...pills.map(({ node }) => node),
    ...nets.flatMap(({ passes }) => [...passes.values()]),
  ]
  const last = Math.max(0, ...all.map(({ layer }) => layer))
  const frames = stack(graph, all, last)

  // A column is as wide as its widest part, and the space after it holds one lane for each bundle.
  const bundles: readonly Bundle[] = [...spread, ...nets]
  const lanes = Array.from({ length: last + 1 }, (_, layer) => lanesOf(bundles, layer))
  const widths = Array.from({ length: last + 1 }, (_, layer) =>
    Math.max(0, ...all.filter((item) => item.layer === layer).map(({ width }) => width)),
  )
  const left: number[] = []
  const deep = Object.keys(graph.groups).length ? gap.frame * 1.2 : 0
  let x = gap.side + deep
  for (const [layer, width] of widths.entries()) {
    left.push(x)
    const count = Math.max(0, ...lanes[layer]!.values()) + (lanes[layer]!.size ? 1 : 0)
    x += width + deep * 2 + (layer < last || count ? gap.side * 2 + count * gap.lane : gap.side)
  }
  const right = (layer: number) => left[layer]! + widths[layer]!
  const laneAt = (layer: number, bundle: Bundle) =>
    right(layer) + deep + gap.side + (lanes[layer]!.get(bundle)! + 0.5) * gap.lane
  /** The edge of a part. An event stands in the middle of its column, and a state fills it. */
  function edge({ layer, width }: Node, side: Side) {
    const slack = layer % 2 ? (widths[layer]! - width) / 2 : 0
    return side === "left" ? left[layer]! + slack : right(layer) - slack
  }

  const placeOf = new Map(pills.map((pill) => [pill.node, pill]))
  const wires = [
    ...spread.flatMap((fan) =>
      fan.pills.map((pill): Wire => {
        const { from, side } = fan
        const { card, item } = placeOf.get(pill)!
        const lane = laneAt(side === "right" ? from.layer : from.layer - 1, fan)
        const far = side === "right" ? "left" : "right"
        const [start, end] = [out(from, side), into(pill, far)]
        const points: Point[] = [
          [edge(from, side), start],
          [lane, start],
          [lane, end],
          [edge(pill, far), end],
        ]
        return { from: card.id, event: item.key, points: straighten(points) }
      }),
    ),
    ...nets.flatMap((net) =>
      net.sources.map((source): Wire => {
        const { to, forward, passes } = net
        const { card, item } = placeOf.get(source)!
        const [side, far]: [Side, Side] = forward ? ["right", "left"] : ["left", "right"]
        const points: Point[] = [[edge(source, side), out(source, side)]]
        // The channels it runs through, each on the right of a layer.
        const end = forward ? to.layer - 1 : to.layer
        for (
          let channel = forward ? source.layer : source.layer - 1;
          ;
          channel += forward ? 1 : -1
        ) {
          const lane = laneAt(channel, net)
          const pass = passes.get(forward ? channel + 1 : channel)
          const y = channel === end ? into(to, far) : pass!.y + pass!.port
          points.push([lane, points.at(-1)![1]], [lane, y])
          if (channel === end) break
        }
        points.push([edge(to, far), into(to, far)])
        return { from: card.id, event: item.key, to: to.id, points: straighten(points) }
      }),
    ),
  ]
  const bottom = Math.max(
    0,
    ...all.map(({ y, height }) => y + height),
    ...frames.map((f) => f.bottom),
  )
  return {
    cards: list.map((card) => {
      const { layer, y, height } = nodes.get(card.id)!
      return { card, x: left[layer]!, y, width: widths[layer]!, height }
    }),
    pills: pills.map(({ card, item, node }) => ({
      card,
      item,
      x: edge(node, "left"),
      y: node.y + (size.head - size.pill) / 2,
      width: node.width,
      height: size.pill,
    })),
    frames: frames.map(({ name, from, to, top, bottom, depth }) => {
      const pad = gap.frame * (1.1 - depth * 0.35)
      return {
        name,
        x: left[from]! - pad,
        y: top,
        width: right(to) - left[from]! + pad * 2,
        height: bottom - top,
      }
    }),
    wires,
    width: Math.max(x, 1),
    height: bottom + gap.side,
  }
}

/** The fewest events that lead to each state. */
function layersOf({ initial, states, edges }: Graph) {
  const found = new Map<string, number>()
  const next = by(edges, ({ from }) => from)
  const known = new Set(states)
  function walk(start: string) {
    if (found.has(start)) return
    found.set(start, 0)
    const queue = [start]
    for (const state of queue)
      for (const { to } of next.get(state) ?? [])
        if (known.has(to) && !found.has(to)) {
          found.set(to, found.get(state)! + 1)
          queue.push(to)
        }
  }
  if (known.has(initial)) walk(initial)
  // An edit can leave a state that nothing leads to.
  for (const state of states) walk(state)
  return found
}

function netsOf(pills: readonly { item: Item; node: Node }[], nodes: Map<string, Node>): Net[] {
  const nets = new Map<string, Net>()
  for (const { item, node: source } of pills)
    for (const id of item.to) {
      const to = nodes.get(id)!
      const forward = to.layer > source.layer
      const key = JSON.stringify([id, forward])
      const net: Net = nets.get(key) ?? { to, forward, sources: [], passes: new Map() }
      nets.set(key, net)
      net.sources.push(source)
      source.out.add(forward ? "right" : "left")
      to.into.add(forward ? "left" : "right")
    }
  for (const { to, forward, sources, passes } of nets.values())
    for (const source of sources) {
      const step = forward ? 1 : -1
      let before = source
      for (let layer = source.layer + step; layer !== to.layer; layer += step) {
        const pass =
          passes.get(layer) ??
          node({
            id: `${to.id} ${layer}`,
            layer,
            // It leaves a group on the way to a state outside.
            group: source.group === to.group ? to.group : undefined,
            height: 10,
            port: 5,
          })
        passes.set(layer, pass)
        link(before, pass)
        before = pass
      }
      link(before, to)
    }
  return [...nets.values()]
}
function link(a: Node, b: Node) {
  a.near.add(b)
  b.near.add(a)
}

type Span = {
  readonly name: string
  readonly from: number
  readonly to: number
  readonly top: number
  readonly bottom: number
  readonly depth: number
}
/** Give every node its height on the page, and every group one band that nothing else enters. */
function stack(graph: Graph, nodes: readonly Node[], last: number): Span[] {
  const inside = by(nodes, ({ group }) => group)
  const parents = new Map(
    Object.entries(graph.groups).map(([name, states]) => [name, around(graph, states, name)]),
  )
  // Shared events stay on top of their group.
  const rank = new Map(nodes.map((node, i) => [node, node.id in graph.groups ? i - 1e6 : i]))
  let best: { cost: number; order: Map<Node, number> } | undefined
  function arrange(): Span[] {
    const floor = Array.from({ length: last + 1 }, (): number => gap.side)
    const spans: Span[] = []
    function band(group: string | undefined, depth: number) {
      const own = [...(inside.get(group) ?? [])].sort((a, b) => rank.get(a)! - rank.get(b)!)
      for (const node of own) {
        node.y = floor[node.layer]!
        floor[node.layer] = node.y + node.height + gap.card
      }
      for (const [name, above] of parents) {
        if (above !== group) continue
        const layers = reach(name)
        const [from, to] = [Math.min(...layers), Math.max(...layers)]
        const top = Math.max(...floor.slice(from, to + 1))
        floor.fill(top + gap.title, from, to + 1)
        band(name, depth + 1)
        const bottom = Math.max(...floor.slice(from, to + 1)) - gap.card + gap.frame
        spans.push({ name, from, to, top, bottom, depth })
        floor.fill(bottom + gap.card, from, to + 1)
      }
    }
    function reach(name: string): number[] {
      const below = [...parents]
        .filter(([, above]) => above === name)
        .flatMap(([child]) => reach(child))
      return [...(inside.get(name) ?? []).map(({ layer }) => layer), ...below]
    }
    band(undefined, 0)
    return spans
  }
  // Move each node toward its neighbors a few times, and keep the order with the shortest wires.
  for (let round = 0; round < 8; round++) {
    arrange()
    let cost = 0
    for (const node of nodes) for (const near of node.near) cost += Math.abs(node.y - near.y)
    if (!best || cost < best.cost - 1) best = { cost, order: new Map(rank) }
    for (const node of nodes) {
      if (node.id in graph.groups || !node.near.size) continue
      const near = [...node.near].map(({ y, port }) => y + port)
      const middle = near.reduce((sum, y) => sum + y, 0) / near.length
      rank.set(node, (node.y + middle) / 2)
    }
  }
  for (const [node, order] of best!.order) rank.set(node, order)
  const spans = arrange()
  // A group is a band, whose parts already stand close.
  if (!spans.length) level(nodes)
  return spans
}

/** Bring every part next to what it is wired to, in the order that the column has. */
function level(nodes: readonly Node[]) {
  const columns = [...by(nodes, ({ layer }) => layer).values()].map((column) =>
    column.sort((a, b) => a.y - b.y),
  )
  for (let round = 0; round < 12; round++)
    for (const column of round % 2 ? [...columns].reverse() : columns) {
      type Block = { top: number; height: number; readonly nodes: Node[] }
      const blocks: Block[] = []
      for (const node of column) {
        const near = [...node.near].map(({ y, port }) => y + port)
        const wish = near.length
          ? near.reduce((sum, y) => sum + y, 0) / near.length - node.port
          : node.y
        let block: Block = { top: wish, height: node.height + gap.card, nodes: [node] }
        // Parts that want the same place share it, as near to their wishes as they can be.
        for (let above = blocks.at(-1); above && above.top + above.height > block.top;) {
          blocks.pop()
          const [a, b] = [above.nodes.length, block.nodes.length]
          block = {
            top: (above.top * a + (block.top - above.height) * b) / (a + b),
            height: above.height + block.height,
            nodes: [...above.nodes, ...block.nodes],
          }
          above = blocks.at(-1)
        }
        blocks.push(block)
      }
      for (const { top, nodes } of blocks) {
        let y = top
        for (const node of nodes) {
          node.y = y
          y += node.height + gap.card
        }
      }
    }
  const top = Math.min(...nodes.map(({ y }) => y))
  for (const node of nodes) node.y = Math.round(node.y - top) + gap.side
}

type Trunk = { readonly bundle: Bundle; readonly before: number[]; readonly after: number[] }
/** The lane of every bundle between a layer and the next, chosen so that few lines cross. */
function lanesOf(bundles: readonly Bundle[], layer: number): Map<Bundle, number> {
  const trunks = bundles.flatMap((bundle): Trunk[] => {
    const before: number[] = []
    const after: number[] = []
    if ("pills" in bundle) {
      const { from, side, pills } = bundle
      if ((side === "right" ? from.layer : from.layer - 1) !== layer) return []
      const [near, far] = side === "right" ? [before, after] : [after, before]
      near.push(out(from, side))
      far.push(...pills.map((pill) => into(pill, side === "right" ? "left" : "right")))
    } else {
      const { to, forward, sources, passes } = bundle
      for (const source of sources) {
        if (forward && source.layer === layer) before.push(out(source, "right"))
        if (!forward && source.layer === layer + 1) after.push(out(source, "left"))
      }
      if (!forward && to.layer === layer) before.push(into(to, "right"))
      if (forward && to.layer === layer + 1) after.push(into(to, "left"))
      for (const [at, pass] of passes) {
        if (at === layer) before.push(pass.y + pass.port)
        if (at === layer + 1) after.push(pass.y + pass.port)
      }
    }
    return before.length + after.length > 1 ? [{ bundle, before, after }] : []
  })
  const span = ({ before, after }: Trunk) => {
    const all = [...before, ...after]
    return [Math.min(...all), Math.max(...all)] as const
  }
  /** The cost of `a` standing left of `b`: its right side crosses `b`, whose left side crosses it. */
  function cost(a: Trunk, b: Trunk) {
    const [low, high] = span(b)
    const [bottom, top] = span(a)
    const crossed =
      a.after.filter((y) => y > low - 1 && y < high + 1).length +
      b.before.filter((y) => y > bottom - 1 && y < top + 1).length
    // Two bundles on one line would read as one.
    const merged = a.after.filter((y) => b.before.some((other) => Math.abs(other - y) < 4)).length
    return crossed + merged * 10
  }
  const order: Trunk[] = []
  for (const trunk of [...trunks].sort(
    (a, b) => span(b)[1] - span(b)[0] - span(a)[1] + span(a)[0],
  )) {
    let best = { at: 0, cost: Infinity }
    for (let at = 0; at <= order.length; at++) {
      const total = order.reduce(
        (sum, other, i) => sum + (i < at ? cost(other, trunk) : cost(trunk, other)),
        0,
      )
      if (total < best.cost) best = { at, cost: total }
    }
    order.splice(best.at, 0, trunk)
  }
  const lanes = new Map<Bundle, number>()
  for (const [i, trunk] of order.entries()) {
    const [low, high] = span(trunk)
    const left = order
      .slice(0, i)
      .filter((other) => span(other)[0] < high + 8 && span(other)[1] > low - 8)
    lanes.set(trunk.bundle, Math.max(-1, ...left.map(({ bundle }) => lanes.get(bundle)!)) + 1)
  }
  return lanes
}

/** Leave out the points that turn nothing. */
function straighten(points: readonly Point[]): Point[] {
  const found: Point[] = []
  for (const point of points) {
    const [a, b] = [found.at(-2), found.at(-1)]
    if (b && b[0] === point[0] && b[1] === point[1]) continue
    if (a && b && ((a[0] === b[0] && b[0] === point[0]) || (a[1] === b[1] && b[1] === point[1])))
      found.pop()
    found.push(point)
  }
  return found
}

const arrangements = new WeakMap<object, { graph: Graph; cards: readonly Card[]; layout: Layout }>()
/** Placing the cards takes a while, so do it once for each machine and draft. */
export function arranged(of: object, read: () => [Graph, Source?]) {
  const known = arrangements.get(of)
  if (known) return known
  const [graph, source] = read()
  const list = cards(graph, source)
  const next = { graph, cards: list, layout: layout(graph, list) }
  arrangements.set(of, next)
  return next
}
