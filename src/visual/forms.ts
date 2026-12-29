import type { Desk } from "./desk.js"
import { spotId, type Spot } from "./diagram.js"
import { h, type Drawn } from "./dom.js"
import type { Draft, Edit, Fault } from "./graph.js"
import { arranged } from "./layout.js"

type Hands = {
  readonly port: number
  readonly picked: Spot | undefined
  readonly pick: (spot: Spot) => void
  readonly change: (edit: Edit) => void
  /** Whether the event to add leads to a state that does not exist yet. */
  readonly fresh: boolean
  readonly renew: (fresh: boolean) => void
}

/** What to change: the picked part of the machine, or how to reach its source first. */
export function editor(desk: Desk, hands: Hands): Drawn[] {
  const { status, answer, draft, refused } = desk
  const { port, picked } = hands
  if (status === "asking") return [h("p", {}, "Looking for the source…")]
  if (status === "away")
    return [
      h("h2", {}, "Start the editor"),
      h(
        "p",
        {},
        "A browser cannot write files, so a tool on your machine does. Run it in your project:",
      ),
      h(
        "pre",
        {},
        "npx -p @understudy-build/fsm fsm-visual" + (port === 4700 ? "" : ` --port ${port}`),
      ),
      h("button", { type: "button", class: "write", onclick: desk.ask }, "Connect"),
    ]
  if (answer?.status === "several")
    return [
      h("h2", {}, "Which machine?"),
      h("p", {}, "Several machines in the source look like this one."),
      h(
        "ul",
        {},
        answer.choices.map(({ id, name }) =>
          h("li", {}, [
            h("button", { type: "button", onclick: () => desk.pick(id) }, `${name}, ${id}`),
          ]),
        ),
      ),
    ]
  if (!draft)
    return [
      h("p", { role: "alert" }, answer && "why" in answer ? answer.why : ""),
      h("button", { type: "button", onclick: desk.ask }, "Try again"),
    ]
  return [
    ...(refused ? [h("p", { role: "status", class: "alert" }, refused)] : []),
    h(
      "p",
      { class: "ask" },
      "Click a state or an event in the diagram to change it. Drag an event onto a state to move its arrow.",
    ),
    ...(picked ? form(draft, { ...hands, spot: picked }) : []),
  ]
}

/** What changed, and the way to the file. Nothing is written before Save. */
export function changes(
  desk: Desk,
  { reloaded, pick, save }: Pick<Hands, "pick"> & { reloaded: boolean; save: () => void },
): Drawn[] {
  const { draft, note, saved, busy, edits } = desk
  if (!draft) return []
  const { file, source, faults, diff } = draft
  const short = file.slice(file.lastIndexOf("/") + 1)
  return [
    h("h2", {}, edits.length ? `${edits.length} not saved` : "Changes"),
    h("p", {}, [lineLink(draft, source.line)]),
    ...(saved
      ? [
          h("p", { role: "status", class: "alert" }, `Saved ${file}. Reload the page to run it.`),
          h("button", { type: "button", onclick: () => location.reload() }, "Reload page"),
        ]
      : []),
    ...(reloaded && !saved && !edits.length
      ? [h("p", { role: "status", class: "alert" }, "The page reloaded, and now runs this file.")]
      : []),
    ...(note ? [h("p", { role: "status", class: "alert" }, note)] : []),
    ...(edits.length
      ? [
          h(
            "ol",
            { "aria-label": "Changes" },
            edits.map((edit) => h("li", {}, told(edit))),
          ),
        ]
      : saved
        ? []
        : [
            h(
              "p",
              { class: "ask" },
              `None yet. What you change waits here until you save it to ${short}.`,
            ),
          ]),
    ...(faults.length && !busy
      ? [
          h("h2", {}, faults.length === 1 ? "1 problem" : `${faults.length} problems`),
          h(
            "ul",
            { class: "faults" },
            faults.map((fault) => problem(draft, { fault, pick })),
          ),
        ]
      : []),
    ...(edits.length
      ? [
          h("h2", {}, `In ${short}`),
          h(
            "pre",
            { class: "diff", tabindex: 0, "aria-label": `Changes to ${file}` },
            diff
              .split("\n")
              .map((line) =>
                h(
                  "span",
                  { class: line[0] === "+" ? "added" : line[0] === "-" ? "gone" : undefined },
                  line + "\n",
                ),
              ),
          ),
          h("p", { class: "tools bar" }, [
            h(
              "button",
              { type: "button", class: "write", disabled: busy, onclick: save },
              busy ? "Checking types…" : faults.length ? "Save with problems" : `Save to ${short}`,
            ),
            h("button", { type: "button", onclick: desk.undo }, "Undo"),
            h("button", { type: "button", onclick: desk.discard }, "Discard all"),
          ]),
        ]
      : []),
  ]
}

function told(edit: Edit): string {
  switch (edit.kind) {
    case "add state":
      return `${edit.event} in ${edit.from} leads to ${edit.state}, a new state`
    case "rename state":
      return `${edit.state} is now called ${edit.name}`
    case "remove state":
      return `${edit.state} is deleted`
    case "add event":
      return `${edit.event} is added to ${edit.from}, and leads to ${edit.to}`
    case "retarget event":
      return `${edit.event} in ${edit.from} leads to ${edit.next} instead of ${edit.to}`
    case "remove event":
      return `${edit.event} is deleted from ${edit.from}`
  }
}

function problem(draft: Draft, { fault, pick }: Pick<Hands, "pick"> & { fault: Fault }): Drawn {
  const spot = spotOf(draft, fault)
  return h("li", {}, [
    spot &&
      h(
        "button",
        {
          type: "button",
          onclick: () => pick(spot),
        },
        spot.item === undefined ? spot.card : `${spot.card}, ${spot.item}`,
      ),
    h("p", {}, fault.message),
    lineLink(draft, fault.line, fault.file),
    fault.detail !== fault.message &&
      h("details", {}, [h("summary", {}, "Compiler message"), h("pre", {}, fault.detail)]),
  ])
}

function form(
  draft: Draft,
  { spot, change, pick, fresh, renew }: Omit<Hands, "port" | "picked"> & { spot: Spot },
): Drawn[] {
  const { graph, source } = draft
  const row = source.rows[spot.card]
  // An edit that is still on its way, or that was refused, names a state that is not there.
  if (!row)
    return graph.states.includes(spot.card)
      ? [
          h("p", {}, "The editor cannot read this state in the source."),
          lineLink(draft, source.line),
        ]
      : []
  const { cards } = arranged(draft, () => [graph, source])
  const items = cards.find(({ id }) => id === spot.card)?.items ?? []
  const fixed = (why: string) =>
    h("p", { class: "fixed" }, `Read only. ${why.replace(/\.?$/, ".")}`)
  const states = (current?: string) =>
    graph.states.map((state) => h("option", { value: state, selected: state === current }, state))
  if (spot.item === undefined) {
    const state = spot.card
    const submit = (event: SubmitEvent) => {
      event.preventDefault()
      return new FormData(event.currentTarget as HTMLFormElement)
    }
    return [
      h("h2", { "data-key": "of " + state }, `State ${state}`),
      lineLink(draft, row.line),
      ...(row.fixed
        ? [fixed(row.fixed)]
        : [
            h(
              "form",
              {
                "data-key": "rename " + state,
                class: "line-up",
                onsubmit: (event: SubmitEvent) => {
                  const raw = submit(event).get("name")
                  const name = typeof raw === "string" ? raw : ""
                  if (name && name !== nameIn(state)) change({ kind: "rename state", state, name })
                },
              },
              [
                h("label", {}, [
                  "Name ",
                  h("input", {
                    name: "name",
                    value: nameIn(state),
                    autocomplete: "off",
                    required: true,
                  }),
                ]),
                h("button", { type: "submit" }, "Rename"),
              ],
            ),
          ]),
      ...(items.length
        ? [
            h("h2", {}, "Its events"),
            h(
              "ul",
              { class: "picks" },
              items.map((item) =>
                h("li", { "data-key": item.key }, [
                  h(
                    "button",
                    { type: "button", onclick: () => pick({ card: state, item: item.key }) },
                    `${item.label} → ${[...item.to, ...item.lost].join(" or ") || (item.again ? state : "stays")}`,
                  ),
                ]),
              ),
            ),
          ]
        : []),
      ...(row.closed
        ? row.closed === row.fixed
          ? []
          : [fixed(row.closed)]
        : [
            h("h2", {}, "Add an event"),
            h(
              "form",
              {
                "data-key": "add " + state,
                "aria-label": `Add an event to ${state}`,
                onsubmit: (event: SubmitEvent) => {
                  const data = submit(event)
                  const read = (key: string) => {
                    const value = data.get(key)
                    return typeof value === "string" ? value.trim() : ""
                  }
                  const [name, to] = [read("event"), read("to")]
                  ;(event.currentTarget as HTMLFormElement).reset()
                  if (to) change({ kind: "add event", from: state, event: name, to })
                  else change({ kind: "add state", state: read("state"), from: state, event: name })
                },
              },
              [
                h("label", {}, [
                  "Event ",
                  h("input", {
                    name: "event",
                    placeholder: "refund",
                    autocomplete: "off",
                    required: true,
                  }),
                ]),
                h("label", {}, [
                  "Leads to ",
                  h(
                    "select",
                    {
                      name: "to",
                      onchange: (event: Event) =>
                        renew(!(event.currentTarget as HTMLSelectElement).value),
                    },
                    [...states(), h("option", { value: "" }, "A new state…")],
                  ),
                ]),
                fresh &&
                  h("label", {}, [
                    "Name of the new state ",
                    h("input", {
                      name: "state",
                      placeholder: "refunded",
                      autocomplete: "off",
                      required: true,
                    }),
                  ]),
                h("button", { type: "submit" }, "Add event"),
              ],
            ),
          ]),
      ...(row.fixed
        ? []
        : [
            h(
              "button",
              {
                type: "button",
                class: "drop",
                onclick: () => change({ kind: "remove state", state }),
              },
              "Delete state",
            ),
          ]),
    ]
  }
  const item = items.find(({ key }) => key === spot.item)
  if (!item) return []
  const event = item.event ?? item.label
  const place = row.events[event]
  const from = spot.card
  if (!place)
    return [
      h("h2", {}, event),
      fixed(row.closed ?? "The diagram cannot find where this event is declared"),
      lineLink(draft, row.line),
    ]
  const goals = [...item.to, ...item.lost, ...(item.again ? [from] : [])]
  return [
    h("h2", { "data-key": "of " + event }, `Event ${event} in ${from}`),
    lineLink(draft, place.line),
    ...(place.fixed ? [fixed(place.fixed)] : []),
    ...(place.fixed
      ? []
      : goals.map((to) =>
          place.pinned[to]
            ? fixed(`To ${to}: ${place.pinned[to]}`)
            : h("label", { "data-key": `move ${event} ${to}` }, [
                "Leads to ",
                h(
                  "select",
                  {
                    onchange: (chosen: Event) => {
                      const next = (chosen.currentTarget as HTMLSelectElement).value
                      if (next !== to) change({ kind: "retarget event", from, event, to, next })
                    },
                  },
                  [
                    !graph.states.includes(to) &&
                      h("option", { value: to, selected: true }, `${to} (missing)`),
                    ...states(to),
                  ],
                ),
              ]),
        )),
    ...(item.stays && !place.fixed
      ? [fixed("It updates the state in place, with no destination")]
      : []),
    ...(place.fixed
      ? []
      : [
          h(
            "button",
            {
              type: "button",
              class: "drop",
              onclick: () => change({ kind: "remove event", from, event }),
            },
            place.name === event ? "Delete event" : `Delete ${place.name} and its replies`,
          ),
        ]),
  ]
}

const nameIn = (state: string) => state.slice(state.lastIndexOf(".") + 1)

/** Where a compiler message belongs on the diagram, if the diagram has that place. */
function spotOf({ source, graph }: Draft, { state, event }: Fault): Spot | undefined {
  if (state === undefined || !source.rows[state]) return undefined
  if (event === undefined) return { card: state }
  // A message can name the work, whose first reply stands for it.
  const inside = graph.groups[state] ?? [state]
  const known = graph.edges.find(
    (edge) =>
      inside.includes(edge.from) && (edge.event === event || edge.event.startsWith(event + ".")),
  )
  return known ? { card: state, item: known.event } : { card: state }
}
export function faultOf(draft: Draft, spot: Spot) {
  const id = spotId(spot)
  return draft.faults.find((fault) => {
    const found = spotOf(draft, fault)
    return found && spotId(found) === id
  })
}

function lineLink({ link, file }: Draft, line: number, other = file): Drawn {
  const text = `${other}:${line}`
  // The link names the file of the machine. Another file has no link of its own.
  if (other !== file) return h("span", { class: "line" }, text)
  const href = link.replace("{line}", String(line))
  const safe = URL.canParse(href) && !/^(javascript|data):$/.test(new URL(href).protocol)
  return safe ? h("a", { class: "line", href }, text) : h("span", { class: "line" }, text)
}
