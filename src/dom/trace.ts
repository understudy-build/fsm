import { owner, type Owner } from "./owner.js"
import { transaction, type Root, type TextBinding } from "./transaction.js"

export type Location = {
  file: string
  line: number
  column: number
  expression: string
  component: string
}
type Read = () => unknown
type Cell = { value: unknown }
type Kind = "machine" | "actor" | "query" | "source" | "deferred"
type Origin = { site: Location; kind: Kind; scope: WeakRef<Owner>; factory?: Location }
type Actor = { state: string; data?: unknown; send: object }
type Resource = {
  origin: Origin
  snapshot?: { state: string; data?: unknown; visit: number }
}
type Target = { node: Node; property: string }
type Entry = {
  site: Location
  skipped?: boolean
  target?: Target
  inputs?: Resource[]
  result?: Result
}
type Result = {
  site: Location
  changed: boolean
  value: unknown
  write?: string
}
type Calculation =
  | { kind: "line"; index: number }
  | { kind: "reuse" }
  | { kind: "rebuild"; reason: string }

type Commit = {
  id: number
  bindings: Result[]
  calculations: (Calculation & { site: Location })[]
  patches: { site: Location; indices: readonly number[]; reason?: string }[]
}

// No global history. Keeping a node alive permits inspecting its last
// dependencies, even after its observer left. The root only keeps one commit.
const cells = new WeakMap<Read, Cell>()
const origins = new WeakMap<Cell, Origin>()
const incoming = new WeakMap<Cell, Iterable<Cell>>()
const sites = new WeakMap<Read, Entry>()
const nodes = new WeakMap<Node, Set<Entry>>()
const visits = new WeakMap<object, number>()
const factories = new WeakMap<object, Location | null>()
const providers = new WeakMap<Owner, Location>()
const latest = new WeakMap<Root, Commit>()
const pending = new WeakMap<object, Commit>()
let serial = 0

export function link(read: Read, cell: Cell) {
  cells.set(read, cell)
}

export function depends(cell: Cell, inputs: Iterable<Cell>) {
  incoming.set(cell, inputs)
}

// Never wrap user components or access a service getter while recording
// provenance. A shared component returned by unrelated calls is ambiguous.
export function supply<T>(result: T, site: Location): T {
  function mark(fn: object) {
    factories.set(fn, factories.has(fn) ? null : site)
  }
  if (typeof result === "function") mark(result)
  else if (result && typeof result === "object") {
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(result))) {
      if (/^[A-Z]/.test(name) && typeof descriptor.value === "function") mark(descriptor.value)
    }
  }
  return result
}

export function component(tag: object) {
  const factory = factories.get(tag)
  if (factory) providers.set(owner(), factory)
}

export function resource<T extends Read>(read: T, site: Location & { kind: Kind }): T {
  const cell = cells.get(read)
  if (cell) {
    const scope = owner()
    const { kind, ...location } = site
    const origin: Origin = { site: location, kind, scope: new WeakRef(scope) }
    for (let parent: Owner | undefined = scope; parent; parent = parent.parent) {
      const factory = providers.get(parent)
      if (factory) {
        origin.factory = factory
        break
      }
    }
    origins.set(cell, origin)
  }
  return read
}

export function binding<T>(read: () => T, site: Location) {
  // A shared selector can feed two distinct positions.
  const select = () => read()
  sites.set(select, { site })
  return select
}

export function target(read: Read, target: Target) {
  const entry = sites.get(read)
  if (entry) entry.target = target
}

function identify(value: object) {
  let id = visits.get(value)
  if (!id) visits.set(value, (id = ++serial))
  return id
}

function sources(inputs: Iterable<Cell>) {
  const result: Resource[] = []
  const seen = new Set(inputs)
  for (const cell of seen) {
    const origin = origins.get(cell)
    if (origin) {
      const dependency: Resource = { origin }
      if (origin.kind === "machine" || origin.kind === "actor") {
        const view = cell.value as Actor | undefined
        if (view?.send && typeof view.send === "object") {
          const { state, data, send } = view
          dependency.snapshot = { state, data, visit: identify(send) }
        }
      }
      result.push(dependency)
    }
    const parents = incoming.get(cell)
    if (parents) for (const parent of parents) seen.add(parent)
  }
  return result
}

// Publish exactly once, in commit order, even when a deferred pass yields.
// Abandoned and failed preparations only mutate the private work record.
function journal() {
  const work = transaction()
  const existing = pending.get(work)
  if (existing) return existing
  const commit: Commit = { id: 0, bindings: [], patches: [], calculations: [] }
  pending.set(work, commit)
  work.writes.push(() => {
    commit.id = ++serial
    latest.set(work.root, commit)
  })
  return commit
}

export function patchPlan(
  read: Read,
  plan: { slots: readonly Read[]; indices: readonly number[]; reason?: string | undefined },
) {
  const cell = cells.get(read)
  const origin = cell && origins.get(cell)
  if (!cell || !origin) return
  const { site } = origin
  const { indices, reason } = plan
  journal().patches.push({ site, indices: [...indices], ...(reason && { reason }) })
  for (const slot of plan.slots) {
    const output = cells.get(slot)
    if (output) depends(output, [cell])
  }
}

export function calculation(site: Location, action: Calculation) {
  journal().calculations.push({ site, ...action })
}

export function unchanged(read: Read) {
  const entry = sites.get(read)
  if (entry) entry.skipped = true
}

export function evaluated(
  read: Read,
  {
    value,
    inputs,
    text,
  }: { value: unknown; inputs: Iterable<Cell>; text?: TextBinding | undefined },
) {
  const entry = sites.get(read)
  if (!entry) return
  if (text) entry.target = { node: text.node, property: "text" }
  const before = text?.value
  const commit = journal()
  const { root, writes } = transaction()
  const changed = !entry.result || !Object.is(value, entry.result.value)
  const next: Result = { site: entry.site, value, changed }
  commit.bindings.push(next)
  writes.push(() => {
    if (entry.target) {
      const { node, property } = entry.target
      let entries = nodes.get(node)
      if (!entries) nodes.set(node, (entries = new Set()))
      entries.add(entry)
      roots.set(entry, root)
      if (changed && !entry.skipped && (!text || !entry.result || text.value !== before))
        next.write = property
      delete entry.skipped
    }
    entry.result = next
    entry.inputs = sources(inputs)
  })
}

const roots = new WeakMap<Entry, Root>()

function describe({ origin, snapshot }: Resource) {
  const { scope, kind, factory, site } = origin
  const owned = kind === "machine" || kind === "deferred"
  const status = scope.deref()?.disposed !== false ? (owned ? "stopped" : "released") : "active"
  return {
    site,
    kind,
    factory,
    owner: owned ? site.component : "external",
    status,
    snapshot,
  } as const
}

/** Inspect a native binding, its dependencies and the latest commit in its root. */
export function inspect(node: Node) {
  const entries = new Set(nodes.get(node))
  for (const child of node.childNodes) {
    if (child.nodeType === 1) continue
    for (const entry of nodes.get(child) ?? []) entries.add(entry)
  }
  const first = entries.values().next().value
  if (!first) return undefined
  return {
    bindings: [...entries].map((entry) => ({
      ...entry.result!,
      property: entry.target!.property,
      resources: entry.inputs!.map(describe),
    })),
    commit: latest.get(roots.get(first)!)!,
  }
}
