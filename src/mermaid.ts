import type { Snapshot, Event, Model } from "./model.js"
import { boot } from "./traversal.js"

function label(name: string) {
  if (name.length === 0) return "∅"
  return name.replace(/[^\p{L}\p{N}_ ]/gu, (char) => `#${char.codePointAt(0)};`)
}

/** Render the declared edges. Guards are not executed. */
export function mermaid<S extends Snapshot, E extends Event, O, R>(
  model: Model<S, E, O, R>,
): string {
  const ids = new Map(model.states.map((state, i) => [state, `s${i}`]))
  return [
    "stateDiagram-v2",
    ...model.states.map((state) => `  state "${label(state)}" as ${ids.get(state)}`),
    `  [*] --> ${ids.get(boot(model)[0]?.from ?? model.initial.state)}`,
    ...model.edges.map(
      ({ from, event, to, kind }) =>
        `  ${ids.get(from)} --> ${ids.get(to)} : ${label(event)}${kind === "stay" ? " (stay)" : ""}`,
    ),
  ].join("\n")
}
