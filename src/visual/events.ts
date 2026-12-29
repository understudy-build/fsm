import { pathOf, stepsOf, wrote } from "../facts.js"
import { teller, title, type Scope } from "../journal.js"
import { glyphs } from "./diagram.js"
import { h, type Drawn } from "./dom.js"
import { relative, type Picked } from "./moment.js"
import { moves, type Move } from "./simulation.js"
import { sample } from "./value.js"

type Hands = {
  readonly send: (move: Move) => void
  readonly pick: (picked: Picked) => void
  readonly render: () => void
  readonly later: () => void
}

/** What can happen next, and the data that a reader types for it. */
export function events({ send, pick, render, later }: Hands) {
  /** The data to send with an event, as a reader typed it. */
  const typed = new Map<string, string>()

  /** The data of an event: what the reader typed, or what it carried the last time. */
  function dataOf({ scope, type, job }: Move): unknown {
    const text = typed.get(keyOf(scope, type))?.trim()
    if (text !== undefined) return text ? (JSON.parse(text) as unknown) : undefined
    const source = teller(scope)
    const name = title(scope, type)
    const last = [...stepsOf(source)]
      .reverse()
      .find(
        (entry) =>
          entry.source === source && entry.event?.type === name && entry.event.data !== undefined,
      )
    const data = last?.event?.data
    // Work with a key wraps each answer in the key, which the next one does not share.
    return job && /^\[?{"(id|value|cause)":/.test(sample(data) ?? "") ? undefined : data
  }
  /** What can happen next. In a simulation, pressing it makes it happen. */
  function next(now: Scope, simulated: boolean): Drawn {
    const list = moves(now)
    const row = (item: Move): Drawn => {
      const { scope, type, to, job } = item
      const path = relative(scope, now)
      const key = keyOf(scope, type)
      let known: unknown
      try {
        known = dataOf(item)
      } catch {
        // The reader is still typing.
      }
      return h("li", { "data-key": key }, [
        h("div", { class: "next" }, [
          h(
            "button",
            {
              type: "button",
              "aria-label": `${simulated ? "Send" : "About"} ${path && path + " › "}${type}, leads to ${to}`,
              onclick() {
                if (simulated) return send(item)
                pick({ path: pathOf(scope), spot: { card: scope.read().state, item: type } })
              },
            },
            [
              h(
                "span",
                { class: "what" },
                [
                  path && h("span", { class: "path" }, path + " › "),
                  job && h("span", { class: "path" }, glyphs[job.plan.kind] + " "),
                  simulated ? wrote({ type, data: known }) : type,
                ].filter((part): part is Drawn => !!part),
              ),
              h("span", { class: "came" }, "→ " + to),
            ],
          ),
          simulated &&
            job?.plan.kind !== "timer" &&
            h(
              "button",
              {
                type: "button",
                title: "Data to send with it",
                "aria-label": `Data of ${type}`,
                "aria-expanded": String(typed.has(key)),
                onclick() {
                  if (!typed.delete(key)) typed.set(key, sample(known) ?? "")
                  render()
                },
              },
              known === undefined ? "+ data" : "data",
            ),
        ]),
        simulated &&
          typed.has(key) &&
          h("textarea", {
            "data-key": "data",
            "aria-label": `JSON for ${type}`,
            placeholder: '{ "amount": 42 }',
            rows: 2,
            spellcheck: "false",
            value: typed.get(key),
            oninput: (event: InputEvent) => {
              typed.set(key, (event.currentTarget as HTMLTextAreaElement).value)
              later()
            },
          }),
      ])
    }
    const name = simulated ? "Send an event" : "What can happen next"
    return h("section", { class: "part", "aria-label": name }, [
      h("h2", {}, name),
      list.length
        ? h("ul", {}, list.map(row))
        : h(
            "p",
            { class: "came" },
            now.over === "stop" ? "Nothing: it stopped." : "Nothing leaves this state.",
          ),
    ])
  }

  return { dataOf, next }
}

const keyOf = (scope: Scope, type: string) => pathOf(scope) + " " + type
