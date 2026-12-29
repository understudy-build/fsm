import { outcome, wrote } from "../facts.js"
import type { Entry, Scope } from "../journal.js"
import { span } from "../show.js"
import { h, type Drawn } from "./dom.js"
import { relative } from "./moment.js"
import type { Run, Simulation } from "./simulation.js"

type Hands = {
  readonly chosen: Scope | undefined
  readonly at: Entry | undefined
  /** How many of the last steps are listed. */
  readonly shown: number
  readonly branches: Drawn | false
  readonly more: () => void
  readonly step: (entry: Entry | undefined) => void
  readonly move: (by: number) => void
}

/** Every step so far, a page at a time. */
export function history(
  steps: readonly Entry[],
  { chosen, at, shown, branches, more, step, move }: Hands,
): Drawn {
  const visible = steps.slice(-shown)
  const start = steps[0]?.at ?? 0
  const last = steps.at(-1)
  const current = at ?? last
  const { dropped = 0 } = chosen?.log ?? {}
  const id = (entry: Entry) => `step-${steps.indexOf(entry)}`
  return h("div", { class: "history" }, [
    h("div", { class: "title" }, [h("h2", {}, "History"), branches]),
    (steps.length > visible.length || dropped > 0) &&
      h("p", { class: "earlier" }, [
        steps.length > visible.length
          ? h(
              "button",
              {
                type: "button",
                onclick: more,
              },
              `${steps.length - visible.length} earlier steps`,
            )
          : `${dropped} earlier steps are gone`,
      ]),
    h(
      "ol",
      {
        role: "listbox",
        tabindex: 0,
        "aria-label": "Steps",
        "aria-activedescendant": current && visible.includes(current) ? id(current) : undefined,
        onkeydown: (event: KeyboardEvent) => {
          const by = { ArrowUp: -1, ArrowDown: 1, Home: -Infinity, End: Infinity }[event.key]
          if (by === undefined) return
          event.preventDefault()
          if (by === Infinity) step(undefined)
          else if (by === -Infinity) step(steps[0])
          else move(by)
        },
      },
      visible.map((entry) => {
        const path = entry.source === chosen ? "" : relative(entry.source, chosen!)
        const failed =
          !entry.to && (entry.kind === "step" || entry.kind === "error" || entry.kind === "late")
        return h(
          "li",
          {
            id: id(entry),
            "data-key": id(entry),
            role: "option",
            class: failed ? "failed" : undefined,
            "aria-selected": String(entry === current),
            onclick: () => step(entry === last ? undefined : entry),
          },
          [
            h("span", { class: "when" }, `+${span(entry.at - start)}`),
            h(
              "span",
              { class: "what" },
              [
                path && h("span", { class: "path" }, path + " "),
                entry.event ? wrote(entry.event) : entry.kind,
              ].filter((part): part is Drawn => part !== ""),
            ),
            h("span", { class: "came" }, outcome(entry)),
          ],
        )
      }),
    ),
  ])
}

/** The ways that a simulation went, once there are several. */
export const branches = ({ run, runs }: Simulation, follow: (run: Run) => void): Drawn | false =>
  runs.length > 1 &&
  h(
    "select",
    {
      "aria-label": "Branch",
      onchange: (event: Event) =>
        follow(runs[(event.currentTarget as HTMLSelectElement).selectedIndex]!),
    },
    runs.map((item) => h("option", { "data-key": item.name, selected: item === run }, item.name)),
  )
