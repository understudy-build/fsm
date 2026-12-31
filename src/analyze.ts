import type { Snapshot, Event, Model, Edge } from "./model.js"
import { boot } from "./traversal.js"

/** Structural paths ignore guards and require no samples or running actor. */
export function analyze<S extends Snapshot, E extends Event, O, R>(model: Model<S, E, O, R>) {
  const outgoing = new Map<string, Edge<S, E>[]>()
  for (const edge of model.edges) {
    const row = outgoing.get(edge.from) ?? []
    row.push(edge)
    outgoing.set(edge.from, row)
  }
  const incoming = new Map<string, Edge<S, E>>()
  const reached = new Set([boot(model)[0]?.from ?? model.initial.state])
  for (const from of reached) {
    for (const edge of outgoing.get(from) ?? []) {
      if (reached.has(edge.to)) continue
      reached.add(edge.to)
      incoming.set(edge.to, edge)
    }
  }
  return {
    unreachable: model.states.filter((state) => !reached.has(state)),
    terminal: model.states.filter((state) => !outgoing.has(state)),
    pathTo(state: S["state"]) {
      if (!reached.has(state)) return undefined
      const path: Edge<S, E>[] = []
      for (let edge = incoming.get(state); edge; edge = incoming.get(edge.from)) path.push(edge)
      return path.reverse()
    },
  }
}
