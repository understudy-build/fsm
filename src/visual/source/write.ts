import type { Edge, Edit, Graph, Source, SourceEvent, SourceRow } from "../graph.js"
import type { Node, SourceFile } from "./compiler.js"
import {
  lineOf,
  type Arrow,
  type Cell,
  type Found,
  type Mention,
  type ObjectLiteral,
  type Property,
  type Row,
} from "./read.js"

/** An edit that the source cannot take. The message goes to the developer. */
export class Refusal extends Error {}
const refuse = (why: string): never => {
  throw new Refusal(why)
}

const named = /^[A-Za-z_$][\w$]*$/
const flat = (rows: readonly Row[]): Row[] =>
  rows.flatMap((row) => [row, ...(row.rows ? flat(row.rows.list) : [])])

type Held = { readonly cell: Cell; readonly owner: Row }
/** A state with everything it handles. Its own events win over those of its groups. */
type Leaf = {
  readonly row: Row
  readonly cells: ReadonlyMap<string, Held>
  readonly partial?: string | undefined
}

function leaves(found: Found): Leaf[] {
  const list: Leaf[] = []
  function visit(row: Row, above: Leaf["cells"], partial: string | undefined) {
    const cells = new Map(above)
    for (const cell of row.cells) cells.set(cell.name, { cell, owner: row })
    const unsure = row.partial ?? partial
    if (row.rows) for (const child of row.rows.list) visit(child, cells, unsure)
    else list.push({ row, cells, partial: unsure })
  }
  for (const row of found.rows.list) visit(row, new Map(), undefined)
  return list
}

/** Part of the states is missing from what was read. */
const missing = ({ rows }: Found): string | undefined =>
  rows.partial ?? flat(rows.list).find((row) => row.rows?.partial)?.rows?.partial

const holder = ({ cells }: Leaf, event: string) =>
  cells.get(event) ?? [...cells.values()].find(({ cell }) => event.startsWith(cell.name + "."))
const senderOf = ({ name }: Cell, event: string): Pick<Edge, "sender"> =>
  event === name ? {} : { sender: event === name + ".when" ? "rule" : "work" }
const keyOf = ({ from, event, to, kind }: Edge) => JSON.stringify([from, event, to, kind])

function edgesOf({ row, cells }: Leaf): Edge[] {
  const edges = new Map<string, Edge>()
  for (const { cell } of cells.values())
    for (const { event, kind, to = row.path } of cell.arrows) {
      const edge = { from: row.path, event, to, kind, ...senderOf(cell, event) }
      edges.set(keyOf(edge), edge)
    }
  return [...edges.values()]
}

/**
 * Whether this source declares that machine: everything read from the source is in the machine, and
 * the source admits what it could not read. Returns how much of the machine the source confirms.
 */
export function agree(found: Found, graph: Graph): number | undefined {
  const states = new Set(graph.states)
  const known = new Set(graph.edges.map(keyOf))
  const list = leaves(found)
  const read = new Map(list.map((leaf) => [leaf.row.path, leaf]))
  if (found.initial && found.initial.path !== graph.initial) return undefined
  if (list.some(({ row }) => !states.has(row.path))) return undefined
  if (!missing(found) && read.size !== states.size) return undefined
  const own = new Set(list.flatMap(edgesOf).map(keyOf))
  for (const key of own) if (!known.has(key)) return undefined
  for (const edge of graph.edges) {
    const leaf = read.get(edge.from)
    if (!leaf || own.has(keyOf(edge))) continue
    const held = holder(leaf, edge.event)
    if (held ? !held.cell.partial : !leaf.partial) return undefined
  }
  return read.size + own.size
}

/** The edges that the machine has and that only code the editor cannot read declares, with the reason. */
function unread(found: Found, graph: Graph) {
  const list = leaves(found)
  const own = new Set(list.flatMap(edgesOf).map(keyOf))
  return graph.edges.flatMap((edge) => {
    const leaf = list.find(({ row }) => row.path === edge.from)
    if (leaf && own.has(keyOf(edge))) return []
    const held = leaf && holder(leaf, edge.event)
    const why = leaf ? (held ? held.cell.partial : leaf.partial) : missing(found)
    return why ? [{ edge, why, held }] : []
  })
}

/** The machine as the source declares it now, with what only the compiled machine can tell. */
function draw(found: Found, known: Graph): Graph {
  const list = leaves(found)
  const read = new Set(list.map(({ row }) => row.path))
  const rest = missing(found) ? known.states.filter((state) => !read.has(state)) : []
  const states = [...read, ...rest]
  // A machine can also list its internal events by name.
  const senders = new Map(known.edges.map(({ event, sender }) => [event, sender]))
  const edges = new Map(
    list.flatMap(edgesOf).map((edge) => {
      const sender = edge.sender ?? senders.get(edge.event)
      return [keyOf(edge), { ...edge, ...(sender && { sender }) }]
    }),
  )
  const fresh = list.filter(({ row }) => !known.states.includes(row.path))
  for (const { edge, held } of unread(found, known)) {
    if (read.has(edge.from) || rest.includes(edge.from)) edges.set(keyOf(edge), edge)
    // A new state in a group takes the events of the group.
    for (const { row, cells } of fresh)
      if (held && cells.get(held.cell.name)?.owner === held.owner) {
        const own = { ...edge, from: row.path, to: edge.kind === "stay" ? row.path : edge.to }
        edges.set(keyOf(own), own)
      }
  }
  const groups: Record<string, string[]> = {}
  for (const row of flat(found.rows.list))
    if (row.rows) {
      const inside = new Set(flat(row.rows.list).map(({ path }) => path))
      groups[row.path] = states.filter(
        (state) =>
          inside.has(state) || (row.rows!.partial && known.groups[row.path]?.includes(state)),
      )
    }
  const runs = (leaf: Leaf | undefined, name: string) =>
    !leaf ||
    leaf.partial !== undefined ||
    leaf.cells.has(name) ||
    [...leaf.cells.values()].some(({ cell }) => cell.members?.includes(name))
  const joined = fresh.flatMap(({ row, cells }) =>
    [...cells.values()].flatMap(({ cell, owner }) => {
      const item = owner !== row && known.work.find(({ name }) => name === cell.name)
      return item ? [{ ...item, state: row.path }] : []
    }),
  )
  return {
    initial: found.initial?.path ?? known.initial,
    states,
    groups,
    edges: [...edges.values()],
    work: known.work
      .filter(
        ({ state, name }) =>
          states.includes(state) &&
          runs(
            list.find(({ row }) => row.path === state),
            name,
          ),
      )
      .concat(joined),
  }
}

function renamed(graph: Graph, from: string, to: string): Graph {
  const swap = (state: string) => (state === from ? to : state)
  return {
    initial: swap(graph.initial),
    states: graph.states.map(swap),
    groups: Object.fromEntries(
      Object.entries(graph.groups).map(([name, states]) => [name, states.map(swap)]),
    ),
    edges: graph.edges.map((edge) => ({ ...edge, from: swap(edge.from), to: swap(edge.to) })),
    work: graph.work.map((item) => ({ ...item, state: swap(item.state) })),
  }
}

/** Where each state and event stands, and what an edit cannot change. */
export function sourceOf(found: Found, graph: Graph): Source {
  const { source, call, contract } = found
  const line = (node: Node) => lineOf(source, node.getStart(source))
  const typed = contract
    ? `The type argument on line ${line(call)} names the states and events. Change it there first`
    : undefined
  const list = flat(found.rows.list)
  const hidden = unread(found, graph)
  const rows = list.map((row): [string, SourceRow] => {
    const events: Record<string, SourceEvent> = {}
    for (const cell of row.cells) {
      const blind = hidden.filter(({ held }) => held?.cell === cell)
      const names = new Set([
        ...cell.arrows.map(({ event }) => event),
        ...blind.map(({ edge }) => edge.event),
      ])
      if (!names.size) names.add(cell.name)
      for (const event of names) {
        const arrows = cell.arrows.filter((arrow) => arrow.event === event)
        const pinned: Record<string, string> = {}
        for (const { to, fixed } of arrows) {
          if (to === undefined) continue
          const twice = arrows.filter((arrow) => arrow.to === to).length > 1
          if (twice) pinned[to] = `Several of its branches lead to ${to}`
          else if (fixed ?? cell.partial) pinned[to] = (fixed ?? cell.partial)!
        }
        for (const { edge, why } of blind) if (edge.event === event) pinned[edge.to] = why
        const first = arrows.find(({ mention }) => mention)
        events[event] = {
          name: cell.name,
          line: line(arrows.length === 1 && first ? first.mention!.literal : cell.property),
          ...(row.fixed && { fixed: row.fixed }),
          pinned,
        }
      }
    }
    const shared = row.rows ? "Rename or remove a group in the source" : undefined
    const fixed = typed ?? shared ?? (row.table && owned(found, row) ? undefined : row.fixed)
    const closed = typed ?? row.fixed ?? (row.body || row.bare ? undefined : row.partial)
    return [
      row.path,
      { line: line(row.property), ...(fixed && { fixed }), ...(closed && { closed }), events },
    ]
  })
  return { line: line(call), rows: Object.fromEntries(rows) }
}

/** The row is a property of the machine itself, whatever its value is. */
function owned({ call }: Found, { property }: Row) {
  return property.pos >= call.pos && property.end <= call.end
}

type Splice = { readonly start: number; readonly end: number; readonly text: string }

/** Make one edit. The result is checked against the machine that the edit should give. */
export function change({ found, graph, edit, parse }: ChangeInput): {
  readonly text: string
  readonly found: Found
  readonly graph: Graph
} {
  const { source } = found
  const splices = write(found, graph, edit)
  const text = splice(source.text, splices)
  const next = parse(text)
  if (!next) refuse("The edit would hide the machine from the editor, so nothing changed.")
  const { from, to, touched } = expected(found, graph, edit)
  const known = from === undefined ? graph : renamed(graph, from, to!)
  const result = draw(next!, known)
  const before = known.edges.filter((edge) => !touched(edge))
  const after = result.edges.filter((edge) => !touched(edge))
  // The name of a state that is gone means the same missing state, wherever it was looked up.
  const plain = (edge: Edge) =>
    result.states.includes(edge.to) ? keyOf(edge) : keyOf({ ...edge, to: "?" + label(edge.to) })
  const same = (a: readonly Edge[], b: readonly Edge[]) => {
    const keys = new Set(b.map(plain))
    return a.length === b.length && a.every((edge) => keys.has(plain(edge)))
  }
  const states = new Set(known.states)
  if (edit.kind === "remove state") states.delete(edit.state)
  if (edit.kind === "add state") states.add(rowOf(found, edit.from).scope.prefix + edit.state)
  const kept = states.size === result.states.length && result.states.every((s) => states.has(s))
  if (!kept || !same(before, after) || !reached(found, edit, result))
    refuse(
      "The edit would change more than it should, so nothing changed. Edit the source instead.",
    )
  return { text, found: next!, graph: result }
}
export type ChangeInput = {
  readonly found: Found
  readonly graph: Graph
  readonly edit: Edit
  /** Read the same machine in the new text. */
  readonly parse: (text: string) => Found | undefined
}

/** The edges that an edit may change. Every other edge must come out as it went in. */
function expected(found: Found, graph: Graph, edit: Edit) {
  const list = leaves(found)
  const users = (row: string, cell: string) =>
    new Set(
      list
        .filter(({ row: { path }, cells }) => {
          const held = cells.get(cell)
          return held ? held.owner.path === row : path === row || within(found, row, path)
        })
        .map(({ row: { path } }) => path),
    )
  const about = (row: string, cell: string) => {
    const from = users(row, cell)
    return (edge: Edge) =>
      from.has(edge.from) && (edge.event === cell || edge.event.startsWith(cell + "."))
  }
  switch (edit.kind) {
    case "rename state": {
      const { state, name } = edit
      return { from: state, to: sibling(state, name), touched: () => false }
    }
    case "remove state":
      return { touched: ({ from }: Edge) => from === edit.state }
    case "add state": {
      const path = rowOf(found, edit.from).scope.prefix + edit.state
      const own = about(edit.from, edit.event)
      // A name that led nowhere leads to the new state.
      const waits = ({ to }: Edge) =>
        to === path || (to === edit.state && !graph.states.includes(edit.state))
      return { touched: (edge: Edge) => edge.from === path || waits(edge) || own(edge) }
    }
    case "add event":
    case "remove event":
    case "retarget event":
      return { touched: about(edit.from, cellOf(found, edit.from, edit.event)?.name ?? edit.event) }
  }
}

/** Whether the edit had its effect. */
function reached(found: Found, edit: Edit, { states, edges }: Graph) {
  const leads = (from: string, event: string, to: string) => {
    const goes = edges.filter((edge) => edge.event === event && edge.to === to)
    return goes.some((edge) => edge.from === from || within(found, from, edge.from))
  }
  switch (edit.kind) {
    case "rename state":
      return states.includes(sibling(edit.state, edit.name)) && !states.includes(edit.state)
    case "remove state":
      return !states.includes(edit.state)
    case "add state": {
      const path = rowOf(found, edit.from).scope.prefix + edit.state
      return states.includes(path) && leads(edit.from, edit.event, path)
    }
    case "remove event":
      return true
    case "add event":
      return leads(edit.from, edit.event, found.land(edit.to))
    case "retarget event":
      return (
        leads(edit.from, edit.event, found.land(edit.next)) &&
        !leads(edit.from, edit.event, edit.to)
      )
  }
}

const label = (path: string) => path.slice(path.lastIndexOf(".") + 1)
const sibling = (path: string, name: string) => path.slice(0, path.lastIndexOf(".") + 1) + name
const rowOf = (found: Found, path: string): Row =>
  flat(found.rows.list).find((row) => row.path === path) ??
  refuse(`The source of ${path} could not be read.`)
const cellOf = (found: Found, path: string, event: string): Cell | undefined => {
  const { cells } = rowOf(found, path)
  return (
    cells.find(({ name }) => name === event) ??
    cells.find(({ arrows }) => arrows.some((arrow) => arrow.event === event)) ??
    cells.find(({ name }) => event.startsWith(name + "."))
  )
}
function within(found: Found, group: string, state: string) {
  const row = flat(found.rows.list).find(({ path }) => path === group)
  return !!row?.rows && flat(row.rows.list).some(({ path }) => path === state)
}

function write(found: Found, graph: Graph, edit: Edit): Splice[] {
  const { source, contract } = found
  const quote = /["']/.exec(source.text.slice(found.call.pos, found.call.end))?.[0] ?? '"'
  const string = (text: string) => {
    const inside = JSON.stringify(text).slice(1, -1)
    return quote === '"'
      ? `"${inside}"`
      : `'${inside.replaceAll('\\"', '"').replaceAll("'", "\\'")}'`
  }
  const key = (name: string) => (named.test(name) ? name : string(name))
  const fresh = (name: string, what: "state" | "event") => {
    if (!name.trim()) refuse(`Name the ${what}.`)
    if (name.includes("."))
      refuse(`A ${what} name cannot hold a dot, which joins the names of groups and replies.`)
    if (name === "__proto__") refuse("JavaScript gives __proto__ a meaning of its own.")
    return name
  }
  const free = (path: string) => {
    if (graph.states.includes(path) || path in graph.groups)
      refuse(`There is already a state ${path}.`)
  }
  if (contract && /state|add/.test(edit.kind))
    refuse(sourceOf(found, graph).rows[flat(found.rows.list)[0]!.path]!.fixed! + ".")

  /** A state of a group can hide an event of the group, where the editor cannot see it. */
  function inherited(row: Row, event: string, { own }: { own: boolean }) {
    const unsure = leaves(found).find(
      ({ row: { path }, partial }) =>
        partial &&
        (own ? path === row.path || within(found, row.path, path) : within(found, row.path, path)),
    )
    if (unsure) refuse(`${unsure.partial}, and may declare ${event} too. Change it in the source.`)
  }

  /** The shortest name that means this state where it is written. */
  function call(target: string, { scope }: Row): string {
    const parts = target.split(".")
    for (let i = parts.length - 1; i >= 0; i--) {
      const name = parts.slice(i).join(".")
      if (found.land(scope.resolve(name)) === found.land(target)) return name
    }
    return refuse(`${target} cannot be named from there.`)
  }
  /** The events of a row see its own states first, when the row is a group with an entry. */
  const speaker = (row: Row): Row => {
    const [inner] = row.rows?.list ?? []
    return inner && inner.scope.prefix !== row.scope.prefix ? { ...row, scope: inner.scope } : row
  }
  function destination(row: Row, target: string) {
    const name = call(target, speaker(row))
    if (found.land(target) !== row.path) return string(name)
    if (!found.to) return refuse(`Import \`to\` first. A state that names itself needs it.`)
    return `${found.to}(${string(name)})`
  }
  function append(row: Row, event: string, value: string): Splice[] {
    if (row.fixed) refuse(row.fixed + ".")
    if (row.cells.some((cell) => cell.name === event))
      refuse(`${row.path} already declares ${event}.`)
    const property = `${key(event)}: ${value}`
    if (row.body) return insert(source, row.body, property)
    if (!row.bare) return refuse((row.partial ?? "Its events cannot be read") + ".")
    const { value: declaration, shorthand, on } = row.bare
    const data = declaration.getText(source)
    const text = `${shorthand ? data + ": " : ""}${on}(${data}, { ${property} })`
    return [{ start: declaration.getStart(source), end: declaration.end, text }]
  }

  switch (edit.kind) {
    case "add event": {
      const row = rowOf(found, edit.from)
      const event = fresh(edit.event, "event")
      if (graph.edges.some((edge) => edge.event === event && within(found, row.path, edge.from)))
        inherited(row, event, { own: false })
      return append(row, event, destination(row, edit.to))
    }
    case "add state": {
      const row = rowOf(found, edit.from)
      const name = fresh(edit.state, "state")
      free(row.scope.prefix + name)
      const group = flat(found.rows.list).find(
        ({ path, partial }) => partial && within(found, path, row.path),
      )
      if (group) refuse(`${group.partial}, and a new state would take them. Add it in the source.`)
      if (!owned(found, row))
        refuse("Its states are written in a constant that the diagram leaves alone.")
      // Inside a group, a new sibling is in reach of its own name.
      return [
        ...insert(source, row.table, `${key(name)}: {}`),
        ...append(row, fresh(edit.event, "event"), string(name)),
      ]
    }
    case "rename state": {
      const row = rowOf(found, edit.state)
      const name = fresh(edit.name, "state")
      if (row.rows || !owned(found, row)) refuse(sourceOf(found, graph).rows[row.path]!.fixed + ".")
      free(sibling(row.path, name))
      const blind = unread(found, graph).find(
        ({ edge }) => edge.kind === "enter" && edge.to === row.path,
      )
      if (blind)
        refuse(`${blind.why}, and it leads to ${row.path}. Rename the state in the source.`)
      if (graph.initial === row.path && !found.initial)
        refuse(
          `The diagram cannot read where the machine starts. Rename ${row.path} in the source.`,
        )
      const { name: label } = row.property as unknown as { readonly name: Node }
      const start = label.getStart(source)
      const short = !(row.property as unknown as { readonly initializer?: Node }).initializer
      const depth = row.path.split(".").length - 1
      const mentions = new Map<number, Splice>()
      for (const mention of found.mentions) {
        if (mention.path !== row.path) continue
        guard(found, mention)
        const { literal } = mention
        const parts = literal.text.split(".")
        parts[depth - (mention.path.split(".").length - parts.length)] = name
        const at = literal.getStart(source)
        const next = parts.join(".")
        const mark = source.text[at]!
        const text = mark === quote ? string(next) : mark + JSON.stringify(next).slice(1, -1) + mark
        const other = mentions.get(at)
        if (other && other.text !== text) refuse("One name stands for two states there.")
        mentions.set(at, { start: at, end: literal.end, text })
      }
      return [
        { start, end: label.end, text: key(name) + (short ? `: ${label.getText(source)}` : "") },
        ...mentions.values(),
      ]
    }
    case "remove state": {
      const row = rowOf(found, edit.state)
      if (row.rows || !owned(found, row)) refuse(sourceOf(found, graph).rows[row.path]!.fixed + ".")
      if (found.initial?.path === row.path) refuse(`The machine starts in ${row.path}.`)
      const parent = row.scope.prefix.slice(0, -1)
      if (parent && found.land(parent) === row.path) refuse(`${parent} starts in ${row.path}.`)
      const why = missing(found)
      if (why) refuse(`${why}, and it may declare ${row.path} too. Remove the state in the source.`)
      return remove(source, row.table, row.property)
    }
    case "remove event": {
      const row = rowOf(found, edit.from)
      const cell = cellOf(found, edit.from, edit.event)
      if (!cell || !row.body) return refuse(`${edit.from} does not declare ${edit.event} itself.`)
      if (row.fixed) refuse(row.fixed + ".")
      inherited(row, edit.event, { own: true })
      return remove(source, row.body, cell.property)
    }
    case "retarget event": {
      const row = rowOf(found, edit.from)
      const cell = cellOf(found, edit.from, edit.event)
      const arrows = cell?.arrows.filter(
        ({ event, to }: Arrow) => event === edit.event && to === found.land(edit.to),
      )
      if (!arrows?.length)
        return refuse(
          cell?.partial
            ? cell.partial + "."
            : `${edit.from} does not declare ${edit.event} itself.`,
        )
      inherited(row, edit.event, { own: false })
      const [{ mention, fixed, bare }] = arrows as [Arrow]
      if (arrows.length > 1) refuse(`Several of its branches lead to ${edit.to}.`)
      const why = fixed ?? row.fixed ?? cell!.partial
      if (why) refuse(why + ".")
      if (!graph.states.includes(edit.next) && !(edit.next in graph.groups))
        refuse(`There is no state ${edit.next}.`)
      const { literal } = mention!
      const text = bare ? destination(row, edit.next) : string(call(edit.next, speaker(row)))
      return [{ start: literal.getStart(source), end: literal.end, text }]
    }
  }
}

/** A name in a constant can change only when this machine alone reads the constant. */
function guard({ source, call }: Found, { via, literal }: Mention) {
  for (const name of via) {
    const uses = [
      ...source.text.matchAll(
        new RegExp(`(?<![\\w$.])${name.replaceAll("$", "\\$")}(?![\\w$])`, "g"),
      ),
    ]
    const shared = uses.filter(({ index }) => index < call.pos || index >= call.end).length > 1
    if (
      shared ||
      new RegExp(`export\\s+const\\s+${name.replaceAll("$", "\\$")}\\b`).test(source.text)
    )
      refuse(
        `\`${name}\` names this state too, on line ${lineOf(source, literal.getStart(source))}, and other code can read it.`,
      )
  }
}

function splice(text: string, splices: readonly Splice[]) {
  let result = text
  for (const { start, end, text: part } of splices.toSorted(
    (a, b) => b.start - a.start || b.end - a.end,
  ))
    result = result.slice(0, start) + part + result.slice(end)
  return result
}

type Layout = { readonly end: number; readonly comma?: number }
/** The comma after a property, past any comment. */
function comma(text: string, end: number): Layout {
  let at = end
  for (;;) {
    const gap = /^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)/.exec(text.slice(at))
    if (!gap) break
    at += gap[0].length
  }
  return text[at] === "," ? { end: at + 1, comma: at } : { end }
}
const lineStart = (text: string, at: number) => text.lastIndexOf("\n", at - 1) + 1
/** The rest of a line, when it holds nothing but a comment. */
function rest(text: string, at: number): number | undefined {
  const tail = /^[^\S\n]*(?:\/\/[^\n]*|\/\*[^\n]*?\*\/)?[^\S\n]*(?=\n|$)/.exec(text.slice(at))
  return tail ? at + tail[0].length : undefined
}

function insert(source: SourceFile, object: ObjectLiteral, property: string): Splice[] {
  const { text } = source
  const breaks = text.includes("\r\n") ? "\r\n" : "\n"
  const last = object.properties.at(-1)
  const close = object.end - 1
  if (!last) {
    const inside = text.slice(object.getStart(source) + 1, close)
    if (!inside.trim()) return [{ start: close - inside.length, end: close, text: ` ${property} ` }]
    const line = lineStart(text, close)
    // A line comment would swallow a property on its own line.
    if (!text.slice(line, close).trim()) {
      const indent = text.slice(line, close)
      return [{ start: line, end: line, text: `${indent}  ${property},${breaks}` }]
    }
    return [{ start: close, end: close, text: `${property} ` }]
  }
  const { end, comma: found } = comma(text, last.end)
  const start = last.getStart(source)
  const line = lineStart(text, start)
  const own = !text.slice(line, start).trim()
  if (!own) {
    return found === undefined
      ? [{ start: last.end, end: last.end, text: `, ${property}` }]
      : [{ start: end, end, text: ` ${property},` }]
  }
  const indent = text.slice(line, start)
  const after = rest(text, end) ?? end
  const at = text[after - 1] === "\r" ? after - 1 : after
  if (found !== undefined) return [{ start: at, end: at, text: `${breaks}${indent}${property},` }]
  if (at === last.end) return [{ start: at, end: at, text: `,${breaks}${indent}${property}` }]
  return [
    { start: last.end, end: last.end, text: "," },
    { start: at, end: at, text: `${breaks}${indent}${property}` },
  ]
}

/** Remove a property with the comments written right above it and on its last line. */
function remove(source: SourceFile, object: ObjectLiteral, property: Property): Splice[] {
  const { text } = source
  const index = object.properties.indexOf(property)
  const before = object.properties[index - 1]
  const { end, comma: found } = comma(text, property.end)
  const isLast = index === object.properties.length - 1
  let start = property.getStart(source)
  const line = lineStart(text, start)
  const tail = rest(text, end)
  if (!text.slice(line, start).trim() && tail !== undefined) {
    start = line
    const floor = before ? before.end : object.getStart(source) + 1
    for (const note of comments(text, { from: floor, to: line }).toReversed()) {
      const above = lineStart(text, note.start)
      const alone = above >= floor && !text.slice(above, note.start).trim()
      if (!alone || !/^[^\S\n]*\n$/.test(text.slice(note.end, start))) break
      start = above
    }
    const stop = Math.min(tail + 1, text.length)
    const splices = [{ start, end: stop, text: "" }]
    if (isLast && found === undefined && before) {
      const { comma: extra } = comma(text, before.end)
      if (extra !== undefined) splices.push({ start: extra, end: extra + 1, text: "" })
    }
    return splices
  }
  if (!before && isLast) {
    const open = object.getStart(source) + 1
    const inside = text.slice(open, property.getStart(source)) + text.slice(end, object.end - 1)
    return inside.trim()
      ? [{ start, end, text: "" }]
      : [{ start: open, end: object.end - 1, text: "" }]
  }
  if (isLast) return [{ start: before!.end, end: property.end, text: "" }]
  const gap = /^[^\S\n]*/.exec(text.slice(end))![0].length
  return [{ start, end: end + gap, text: "" }]
}
/** The comments between two properties, where nothing else but a comma can stand. */
const comments = (text: string, { from, to }: { from: number; to: number }) =>
  Array.from(text.slice(from, to).matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g), (note) => ({
    start: from + note.index,
    end: from + note.index + note[0].length,
  }))

/** The state and event around a position, for a message of the compiler. */
export function locate(found: Found, at: number): { state?: string; event?: string } {
  const holds = (node: Node) => at >= node.getStart(found.source) && at < node.end
  const list = flat(found.rows.list)
  const states = new Set(list.map(({ path }) => path))
  for (const row of list)
    for (const cell of row.cells) {
      const arrow = cell.arrows.find(({ mention }) => mention && holds(mention.literal))
      // A message about a whole task or child is about the reply that leads nowhere, if one does.
      const lost =
        !missing(found) && cell.arrows.find(({ to }) => to !== undefined && !states.has(to))
      if (arrow || holds(cell.property))
        return {
          state: row.path,
          event: (arrow || lost || cell.arrows[0])?.event ?? cell.name,
        }
    }
  const row = list.findLast(({ property }) => holds(property))
  return row ? { state: row.path } : {}
}
