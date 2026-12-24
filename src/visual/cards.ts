import type { Edge, Graph, Source, WorkKind } from "./graph.js"

/** One line of a card: an event, or work that sends none. */
export type Item = {
  readonly key: string
  /** Absent on work without a reply. */
  readonly event?: string
  readonly label: string
  readonly kind?: WorkKind | "rule"
  /** The work it belongs to, on its first line. */
  readonly work?: string
  /** States of the machine, without the one it stands in. */
  readonly to: readonly string[]
  /** Destinations that the machine does not have. */
  readonly lost: readonly string[]
  /** It enters its own state again. */
  readonly again: boolean
  readonly stays: boolean
}
/** A state, or the events that a whole group shares. */
export type Card = {
  readonly id: string
  readonly title: string
  readonly shared: boolean
  /** The smallest group around it. */
  readonly group?: string | undefined
  readonly items: readonly Item[]
}

/** A long name keeps its start on the diagram, and stays whole for a screen reader. */
export const clip = (text: string) => (text.length > 36 ? text.slice(0, 35) + "…" : text)

export function by<A, K>(list: readonly A[], keyOf: (item: A) => K) {
  const found = new Map<K, A[]>()
  for (const item of list) {
    const key = keyOf(item)
    const group = found.get(key)
    if (group) group.push(item)
    else found.set(key, [item])
  }
  return found
}

/** The smallest group that holds all of these states, other than the group itself. */
export function around({ groups }: Graph, states: readonly string[], self?: string) {
  let best: string | undefined
  for (const [name, members] of Object.entries(groups)) {
    if (name === self || !states.every((state) => members.includes(state))) continue
    if (self !== undefined && members.length <= states.length && !self.startsWith(name + "."))
      continue
    if (best === undefined || members.length < groups[best]!.length) best = name
  }
  return best
}

/** Which card declares an event. The source knows; without it, what all members share is shared. */
function owners(graph: Graph, source: Source | undefined) {
  const chain = (state: string) => {
    const found: string[] = []
    let at = around(graph, [state])
    while (at !== undefined && !found.includes(at)) {
      found.push(at)
      at = around(graph, graph.groups[at]!, at)
    }
    return found
  }
  const chains = new Map(graph.states.map((state) => [state, chain(state)]))
  const holds = (row: string, name: string) => {
    const events = source?.rows[row]?.events ?? {}
    return Object.entries(events).some(([event, { name: cell }]) => event === name || cell === name)
  }
  return (state: string, name: string, same: (other: string) => boolean): string => {
    const above = chains.get(state) ?? []
    if (source)
      return holds(state, name) ? state : (above.find((group) => holds(group, name)) ?? state)
    return (
      [...above]
        .reverse()
        .find((group) => graph.groups[group]!.length > 1 && graph.groups[group]!.every(same)) ??
      state
    )
  }
}

/** The cards of a machine, in the order it declares them. */
export function cards(graph: Graph, source?: Source): Card[] {
  const owner = owners(graph, source)
  const states = new Set(graph.states)
  const from = by(graph.edges, (edge) => edge.from)
  const jobs = by(graph.work, ({ state }) => state)
  const sign = (edges: readonly Edge[] | undefined, event: string) =>
    JSON.stringify(
      (edges ?? [])
        .filter((edge) => edge.event === event)
        .map(({ to, kind }) => (kind === "stay" ? "" : to))
        .sort(),
    )
  const items = new Map<string, Map<string, Item>>()
  for (const state of graph.states) {
    const edges = from.get(state) ?? []
    const work = jobs.get(state) ?? []
    const events = by(edges, ({ event }) => event)
    const jobOf = (event: string) =>
      work.find(({ name }) => event.startsWith(name + ".")) ??
      (edges.some((edge) => edge.event === event && edge.sender === "rule")
        ? { name: event.replace(/\.when$/, ""), kind: "rule" as const }
        : undefined)
    const seen = new Set<string>()
    function add(row: string, item: Item) {
      const list = items.get(row) ?? new Map<string, Item>()
      items.set(row, list)
      if (!list.has(item.key)) list.set(item.key, item)
    }
    for (const [event, list] of events) {
      const job = jobOf(event)
      const mine = sign(edges, event)
      const row = owner(state, event, (other) => sign(from.get(other), event) === mine)
      const first = job && !seen.has(job.name)
      if (job) seen.add(job.name)
      const shared = row !== state
      const enters = list.filter(({ kind }) => kind === "enter").map(({ to }) => to)
      const goals = new Set(enters.filter((to) => shared || to !== state))
      add(row, {
        key: event,
        event,
        // A timer and a rule have one reply, so its suffix says nothing.
        label: job && /^(timer|rule)$/.test(job.kind) ? job.name : event,
        ...(job && { kind: job.kind }),
        ...(first && { work: job.name }),
        to: [...goals].filter((to) => states.has(to)),
        lost: [...goals].filter((to) => !states.has(to)),
        again: !shared && enters.includes(state),
        stays: list.some(({ kind }) => kind === "stay"),
      })
    }
    for (const { name, kind } of work) {
      if (seen.has(name)) continue
      const has = (other: string) => !!jobs.get(other)?.some((item) => item.name === name)
      add(owner(state, name, has), {
        key: `${name} (${kind})`,
        label: name,
        kind,
        work: name,
        to: [],
        lost: [],
        again: false,
        stays: false,
      })
    }
  }
  const made = graph.states.map((state): Card => {
    const group = around(graph, [state])
    const title =
      group !== undefined && state.startsWith(group + ".") ? state.slice(group.length + 1) : state
    return {
      id: state,
      title,
      shared: false,
      group,
      items: [...(items.get(state)?.values() ?? [])],
    }
  })
  // Members read better in the group after its shared events, so a group comes first.
  const shared = Object.keys(graph.groups).flatMap((group): Card[] => {
    const list = items.get(group)
    return list || source
      ? [
          {
            id: group,
            title: "any of " + group,
            shared: true,
            group,
            items: [...(list?.values() ?? [])],
          },
        ]
      : []
  })
  return [...shared, ...made]
}
