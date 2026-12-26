import type { Point } from "@understudy-build/figure"
import { toPoint } from "@understudy-build/figure/dom"

import {
  begin,
  caller,
  entriesOf,
  headline,
  jobs,
  outcome,
  outline,
  pathOf,
  regionsOf,
  rewind,
  site,
  stepsOf,
  waits,
  wrote,
  type Job,
} from "../facts.js"
import { record, type Recording } from "../inspect.js"
import {
  birthOf,
  handle,
  label,
  running,
  scopeOf,
  teller,
  title,
  watchers,
  type Entry,
  type Model,
  type Scope,
} from "../journal.js"
import { reproduce } from "../reproduce.js"
import { span } from "../show.js"
import type { Card } from "./cards.js"
import { desk, type Desk } from "./desk.js"
import { diagram, glyphs, spotId, type Look, type Spot } from "./diagram.js"
import { draw, fill, h, type Drawn } from "./dom.js"
import { changes, editor, faultOf } from "./forms.js"
import type { Edit, Graph } from "./graph.js"
import { arranged, type Layout } from "./layout.js"
import { find, forecasted, scopeAt, taken, why, work, type Picked } from "./moment.js"
import { copy, make, moves, scopeIn, type Copy, type Move } from "./simulation.js"
import { css } from "./style.js"
import { sample, tree, veil } from "./value.js"

export type Options = {
  /** The port of `fsm-visual`, the tool that edits source files. */
  readonly port: number
  readonly scope?: Scope | undefined
}
/** An actor that the page did not start: a recording that runs again, or a production actor. */
type Extra = { readonly scope: Scope; readonly name: string; readonly differs?: string }
/** One way that a simulation went. Going back and sending something else starts another. */
type Run = Copy & { readonly name: string }
type Simulation = {
  /** The actor and the step that it copies. */
  readonly of: Scope
  readonly at: Entry | undefined
  runs: readonly Run[]
  run: Run
}
type Mode = "Inspect" | "Simulate" | "Edit"

const memory = "fsm-visual"
const page = 100

export function panel({ port, scope: first }: Options) {
  const host = document.createElement("fsm-visual")
  const root = host.attachShadow({ mode: "open" })
  const style = document.createElement("style")
  style.textContent = css
  const body = document.createElement("div")
  body.className = "root"
  root.append(style, body)
  document.body.append(host)
  // The app must not take a key or a click in the panel for its own.
  for (const type of isolated) host.addEventListener(type, (event) => event.stopPropagation())

  let { folded, height } = remembered()
  let chosen = first
  const extras: Extra[] =
    first && !running().includes(first.log.root) ? [{ scope: first.log.root, name: "" }] : []
  /** The step on screen. Undefined follows the actor. */
  let at: Entry | undefined
  let picked: Picked | undefined
  let hovered: Picked | undefined
  let dragged:
    | { from: Picked; start: Point; at: Point; over?: string | undefined; moved: boolean }
    | undefined
  let zoom: number | undefined
  let shown = page
  let simulation: Simulation | undefined
  let editing: { readonly desk: Desk; fresh: boolean; reloaded?: true } | undefined
  /** The page can reload as soon as the file changes, so the next one goes on from here. */
  let resumed = left()
  /** Edits that are not saved outlive a visit to another mode or actor. */
  const desks = new WeakMap<Model, Desk>()
  const closing = new AbortController()
  /** The data to send with an event, as a reader typed it. */
  const typed = new Map<string, string>()
  let notice: string | undefined
  const focus = new Map<string, string>()
  /** The parts of the data that a reader opened, secrets included. */
  const open = new Set<string>()
  /** The actors whose children are all listed. */
  const whole = new WeakSet<Scope>()
  const folds = {
    has: (path: string) => open.has(path),
    toggle(path: string) {
      if (!open.delete(path)) open.add(path)
      render()
    },
  }

  const copies = new WeakSet<Scope>()
  const roots = () => (simulation ? [simulation.run.root] : apps())
  const apps = () => {
    const live = running().filter(
      (scope) => !copies.has(scope) && !extras.some((extra) => extra.scope === scope),
    )
    const stopped = live.filter(({ over }) => over === "stop")
    // Stopped actors stay in memory until the engine collects them.
    return [
      ...live.filter(({ over }) => over !== "stop"),
      ...extras.map(({ scope }) => scope),
      ...stopped.slice(-5),
    ]
  }
  /** Actors of the same machine count up, in the order that the panel met them. */
  const numbers = new WeakMap<Scope, number>()
  const counts = new WeakMap<object, number>()
  function numberOf(scope: Scope) {
    const known = numbers.get(scope)
    if (known) return known
    const kind = scope.model ?? numbers
    const next = (counts.get(kind) ?? 0) + 1
    counts.set(kind, next)
    numbers.set(scope, next)
    return next
  }
  /** The file of a machine names it, with its line when the file has several. */
  function nameOf(scope: Scope): string {
    if (scope.above) return label(scope)
    if (scope === simulation?.run.root) return nameOf(simulation.of.log.root)
    const extra = extras.find((item) => item.scope === scope)?.name
    if (extra) return extra
    const birth = ({ model }: Scope) =>
      /([^/\\]+?)\.\w+(:\d+):\d+$/.exec((model && caller(birthOf(model))) ?? "")
    const [, file = "actor", line] = birth(scope) ?? []
    const shares = apps().some((other) => other.model !== scope.model && birth(other)?.[1] === file)
    const number = numberOf(scope)
    return file + (shares && line ? line : "") + (number > 1 ? ` ${number}` : "")
  }

  let frame = 0
  function later() {
    // A frame groups the steps of one task, and comes when their work has started.
    frame ||= requestAnimationFrame(() => {
      frame = 0
      render()
    })
  }
  watchers.add(later)
  // Durations and countdowns move without a step.
  const calm = matchMedia("(prefers-reduced-motion: reduce)")
  let ticks = 0
  const clock = setInterval(() => {
    if (folded || at || !chosen || document.hidden) return
    const timed = !calm.matches && jobs(chosen).some(({ due }) => due !== undefined && due < 10_000)
    if (timed || ++ticks % 5 === 0) later()
  }, 200)
  const resized = new ResizeObserver(later)
  resized.observe(host)

  function choose(scope: Scope) {
    chosen = scope
    const mode = modeNow()
    if (at && !entriesOf(scope).includes(at)) at = undefined
    picked = hovered = editing = notice = undefined
    zoom = undefined
    shown = page
    // Another actor can keep a secret under the same name.
    open.clear()
    if (mode === "Edit") edit(scope)
    render()
  }
  const modeNow = (): Mode => (editing ? "Edit" : simulation ? "Simulate" : "Inspect")
  function enter(mode: Mode) {
    if (mode === modeNow()) return
    left()
    if (simulation) chosen = simulation.of
    const [scope, moment] = [chosen!, simulation ? simulation.at : at]
    simulation = editing = undefined
    choose(scope)
    at = mode === "Inspect" ? moment : undefined
    if (mode === "Simulate") simulate(scope, moment)
    else if (mode === "Edit") edit(scope)
    render()
  }
  function repeat(of: Scope, moment: Entry | undefined) {
    const made = copy(of, moment)
    copies.add(made.root)
    return made
  }
  function simulate(of: Scope, moment: Entry | undefined, from = moment) {
    notice = picked = undefined
    try {
      const run = { ...repeat(of, from), name: "Main" }
      simulation = { of, at: moment, runs: [run], run }
      follow(run, of)
    } catch (cause) {
      notice = `This actor cannot be simulated. ${cause instanceof Error ? cause.message : String(cause)}`
    }
    render()
  }
  /** Start a copy at the first step of the machine. The app keeps its state. */
  function reset() {
    const { of, at: moment } = simulation ?? { of: chosen!, at }
    simulate(of, moment, entriesOf(of.log.root)[0])
  }
  /** Look at a run, at the same actor when it has it. */
  function follow(run: Run, scope: Scope) {
    simulation!.run = run
    let next = scopeIn(run.root, scope) ?? run.root
    // An actor that finished leaves the stage to its parent.
    while (next.above && !next.above.below.has(next)) next = next.above
    if (next !== chosen) {
      zoom = undefined
      picked = hovered = undefined
    }
    chosen = next
    at = undefined
  }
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
  function send(move: Move) {
    let data: unknown
    try {
      data = dataOf(move)
    } catch (cause) {
      notice = `The data of ${move.type} is not JSON. ${cause instanceof Error ? cause.message : ""}`
      return render()
    }
    notice = picked = undefined
    const { run, runs } = simulation!
    let next = run
    if (at && at !== stepsOf(run.root).at(-1)) {
      next = { ...repeat(run.root, at), name: `${runs.length + 1}: ${move.type}` }
      simulation!.runs = [...runs, next]
    }
    make(next, move, data)
    follow(next, chosen!)
    render()
  }
  function step(entry: Entry | undefined) {
    at = entry
    render()
    body.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" })
  }
  function move(by: number) {
    const all = chosen ? entriesOf(chosen) : []
    const index = at ? all.indexOf(at) : all.length - 1
    const next = index + by
    if (next >= 0)
      step(next >= all.length - 1 && by > 0 ? undefined : all[Math.min(next, all.length - 1)])
  }

  function render() {
    begin()
    let drawn: Drawn
    try {
      drawn = veil(() => (folded ? launcher() : inspector()))
    } catch (cause) {
      // The data of an app can throw while it is read.
      drawn = failure(cause)
    }
    fill(body, [drawn])
    settle()
  }
  const failure = (cause: unknown) =>
    h(
      "section",
      { class: "panel", "data-key": "failure", "aria-label": "State machine inspector" },
      [
        h("div", { class: "details" }, [
          h(
            "p",
            { role: "alert", class: "alert" },
            `The inspector failed. ${cause instanceof Error ? cause.message : String(cause)}`,
          ),
          h("button", { type: "button", onclick: render }, "Try again"),
          h("button", { type: "button", class: "close", onclick: () => toggle(true) }, "Hide"),
        ]),
      ],
    )

  function launcher(): Drawn {
    const live = apps().filter(({ over }) => over !== "stop")
    return h(
      "button",
      { type: "button", class: "launcher", "data-key": "launcher", onclick: () => toggle(false) },
      `Inspect ${live.length} ${live.length === 1 ? "machine" : "machines"}`,
    )
  }
  function toggle(next: boolean) {
    folded = next
    remember({ folded, height })
    render()
    ;(body.querySelector(folded ? ".launcher" : ".close") as HTMLElement | null)?.focus()
  }

  function inspector(): Drawn {
    const list = roots()
    const back = resumed && list.find((scope) => nameOf(scope) === resumed)
    if (back) {
      resumed = undefined
      chosen = back
      edit(back)
      editing!.reloaded = true
    }
    if (!chosen) chosen = [...list].sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0))[0]
    const top = chosen?.log.root
    if (top) top.log.limit = Math.max(top.log.limit, 1000)
    const steps = chosen ? entriesOf(chosen) : []
    if (at && !steps.includes(at)) {
      at = undefined
      notice = "That step is gone: the actor keeps its recent steps only."
    }
    const then = top && at ? rewind(top, at) : top
    const now = chosen && then && find(then, chosen)
    return h(
      "section",
      {
        class: "panel",
        "data-key": "panel",
        "aria-label": "State machine inspector",
        "data-mode": modeNow(),
        style: `height:${height}vh`,
        onkeydown: (event: KeyboardEvent) => {
          if (event.key === "Escape" && !dragged && picked) {
            picked = undefined
            render()
          }
        },
      },
      [
        sizer(),
        header(now),
        h("div", { class: "columns" }, [
          h("div", { class: "side" }, [
            actors(list),
            ...(now && editing ? [edits(editing)] : now ? [next(now), data(now)] : []),
          ]),
          h("div", { class: "middle" }, [stage(now), controls(steps)]),
          h("div", { class: "side" }, [
            ...(editing ? [] : [history(steps)]),
            h(
              "aside",
              { class: "details", "aria-label": editing ? "Changes" : "Details", tabindex: 0 },
              details(now),
            ),
          ]),
        ]),
        h("p", { class: "unseen", role: "status" }, now ? announced(now) : ""),
      ],
    )
  }

  let told = { text: "", at: 0 }
  /** The state for a screen reader, once a second at most. */
  function announced(now: Scope) {
    const text = `${nameOf(chosen!)} is in ${now.read().state}${at ? ", at an earlier step" : ""}`
    if (text !== told.text && Date.now() - told.at > 1000) told = { text, at: Date.now() }
    return told.text
  }

  function sizer(): Drawn {
    const resize = (next: number) => {
      height = Math.round(Math.min(95, Math.max(20, next)))
      remember({ folded, height })
      render()
    }
    return h("div", {
      class: "sizer",
      role: "separator",
      tabindex: 0,
      "aria-orientation": "horizontal",
      "aria-label": "Height of the inspector",
      "aria-valuenow": height,
      "aria-valuemin": 20,
      "aria-valuemax": 95,
      onkeydown: (event: KeyboardEvent) => {
        const by = { ArrowUp: 5, ArrowDown: -5 }[event.key]
        if (!by) return
        event.preventDefault()
        resize(height + by)
      },
      onpointerdown: (event: PointerEvent) => {
        event.preventDefault()
        ;(event.currentTarget as Element).setPointerCapture(event.pointerId)
      },
      onpointermove: (event: PointerEvent) => {
        if ((event.currentTarget as Element).hasPointerCapture(event.pointerId))
          resize(100 - (event.clientY / innerHeight) * 100)
      },
    })
  }

  function header(now: Scope | undefined): Drawn {
    const model = chosen?.model
    return h("header", {}, [
      h(
        "h1",
        {},
        [
          chosen ? nameOf(chosen) : "No actor",
          now ? h("span", { class: "state" }, now.read().state) : false,
          chosen?.log.root.over === "stop" && h("span", { class: "over" }, "stopped"),
        ].filter((part): part is Drawn => !!part),
      ),
      model &&
        h(
          "div",
          { class: "modes", role: "group", "aria-label": "Mode" },
          (["Inspect", "Simulate", "Edit"] as const).map((mode) =>
            h(
              "button",
              {
                type: "button",
                title: modes[mode],
                "aria-pressed": String(mode === modeNow()),
                onclick: () => enter(mode),
              },
              mode,
            ),
          ),
        ),
      h("div", { class: "tools" }, [
        model &&
          h("details", { class: "menu" }, [
            h("summary", {}, "Recording"),
            h("div", { onclick: closeMenu }, [
              h(
                "button",
                {
                  type: "button",
                  title: "Download every step with its data, secrets included",
                  onclick: save,
                },
                "Save recording",
              ),
              h("button", { type: "button", onclick: load }, "Open recording"),
            ]),
          ]),
        h("button", { type: "button", class: "close", onclick: () => toggle(true) }, "Hide"),
      ]),
    ])
  }
  const closeMenu = () => body.querySelector(".menu")?.removeAttribute("open")

  /** Walk through the steps, and size the diagram. */
  function controls(steps: readonly Entry[]): Drawn {
    const tool = (
      name: string,
      sign: string,
      attrs: { onclick: () => void; disabled?: boolean; "aria-pressed"?: string },
    ) => h("button", { type: "button", "aria-label": name, title: name, ...attrs }, sign)
    return h("div", { class: "controls" }, [
      chosen?.model &&
        !editing &&
        h(
          "button",
          { type: "button", title: "Start again from the first step, on a copy", onclick: reset },
          "Reset",
        ),
      !editing &&
        h("div", { class: "walk", role: "group", "aria-label": "Steps" }, [
          tool("Step back", "‹", {
            disabled: !steps.length || (at ?? steps.at(-1)) === steps[0],
            onclick: () => move(-1),
          }),
          tool("Step forward", "›", { disabled: !at, onclick: () => move(1) }),
          h(
            "button",
            { type: "button", "aria-pressed": String(!at), onclick: () => step(undefined) },
            simulation ? "Latest" : "Live",
          ),
        ]),
      chosen?.model &&
        h("div", { class: "zoom", role: "group", "aria-label": "Size of the diagram" }, [
          tool("Zoom out", "−", { onclick: () => scale(1 / 1.25) }),
          tool("Fit the diagram", "Fit", { onclick: () => scale(undefined) }),
          tool("Zoom in", "+", { onclick: () => scale(1.25) }),
        ]),
    ])
  }

  function save() {
    const recording = JSON.stringify(record(handle(chosen!.log.root)), undefined, 2)
    const link = document.createElement("a")
    link.href = URL.createObjectURL(new Blob([recording], { type: "application/json" }))
    link.download = `${nameOf(chosen!.log.root).replace(/\W+/g, "-")}-recording.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  function load() {
    const input = document.createElement("input")
    input.type = "file"
    input.accept = "application/json,.json"
    input.hidden = true
    // Safari forgets an input that is not in the page before the file arrives.
    root.append(input)
    input.oncancel = () => input.remove()
    input.onchange = async () => {
      input.remove()
      const [file] = input.files ?? []
      if (!file) return
      try {
        play(chosen!.log.root.model!, {
          recording: JSON.parse(await file.text()) as Recording,
          name: file.name,
        })
      } catch (cause) {
        notice = `${file.name} did not open. ${cause instanceof Error ? cause.message : String(cause)}`
        render()
      }
    }
    input.click()
  }
  /** Run a recording again and show it like an actor. */
  function play(model: Model, { recording, name }: { recording: Recording; name: string }) {
    const result = reproduce(model, recording)
    const scope = scopeOf(result.sim)
    if (!scope) throw new Error("Recordings open in a development build only.")
    extras.push({
      scope,
      name,
      ...(result.status === "different" && {
        differs: `This machine does something else at step ${result.step + 1} of the recording: ${result.why}.`,
      }),
    })
    simulation = undefined
    choose(scope)
  }

  function actors(list: readonly Scope[]): Drawn {
    const line = (scope: Scope): Drawn => {
      const below = [...scope.below]
      const visible = whole.has(scope) ? below : below.slice(0, 20)
      return h("li", { class: scope.over === "stop" ? "stopped" : undefined }, [
        h(
          "button",
          {
            type: "button",
            title: scope.above || simulation ? undefined : site(scope),
            "aria-current": scope === chosen ? "true" : undefined,
            onclick: () => choose(scope),
          },
          [
            h("span", { class: "name" }, nameOf(scope)),
            h("span", { class: "state" }, scope.over === "stop" ? "stopped" : scope.read().state),
          ],
        ),
        below.length > 0 &&
          h("ul", {}, [
            ...visible.map(line),
            below.length > visible.length &&
              h("li", {}, [
                h(
                  "button",
                  {
                    type: "button",
                    onclick: () => {
                      whole.add(scope)
                      render()
                    },
                  },
                  `${below.length - visible.length} more`,
                ),
              ]),
          ]),
      ])
    }
    return h("nav", { class: "actors", "aria-label": "Actors" }, [
      h("h2", {}, "Actors"),
      list.length
        ? h("ul", {}, list.map(line))
        : h(
            "p",
            {},
            "No actor is in memory. Production builds do not list theirs: pass one to inspect.",
          ),
    ])
  }

  /** What can happen next. In a simulation, pressing it makes it happen. */
  function next(now: Scope): Drawn {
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
              "aria-label": `${simulation ? "Send" : "About"} ${path && path + " › "}${type}, leads to ${to}`,
              onclick() {
                if (simulation) return send(item)
                picked = { path: pathOf(scope), spot: { card: scope.read().state, item: type } }
                render()
              },
            },
            [
              h(
                "span",
                { class: "what" },
                [
                  path && h("span", { class: "path" }, path + " › "),
                  job && h("span", { class: "path" }, glyphs[job.plan.kind] + " "),
                  simulation ? wrote({ type, data: known }) : type,
                ].filter((part): part is Drawn => !!part),
              ),
              h("span", { class: "came" }, "→ " + to),
            ],
          ),
          simulation &&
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
        simulation &&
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
    const name = simulation ? "Send an event" : "What can happen next"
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
  const data = (now: Scope): Drawn | false =>
    now.read().data !== undefined &&
    h("section", { class: "part", "aria-label": "Data" }, [
      h("h2", {}, "Data"),
      tree(now.read().data, folds),
    ])

  function history(steps: readonly Entry[]): Drawn {
    const visible = steps.slice(-shown)
    const start = steps[0]?.at ?? 0
    const last = steps.at(-1)
    const current = at ?? last
    const { dropped = 0 } = chosen?.log ?? {}
    const id = (entry: Entry) => `step-${steps.indexOf(entry)}`
    return h("div", { class: "history" }, [
      h("div", { class: "title" }, [
        h("h2", {}, "History"),
        simulation &&
          simulation.runs.length > 1 &&
          h(
            "select",
            {
              "aria-label": "Branch",
              onchange: (event: Event) => {
                follow(
                  simulation!.runs[(event.currentTarget as HTMLSelectElement).selectedIndex]!,
                  chosen!,
                )
                render()
              },
            },
            simulation.runs.map((run) =>
              h("option", { "data-key": run.name, selected: run === simulation!.run }, run.name),
            ),
          ),
      ]),
      (steps.length > visible.length || dropped > 0) &&
        h("p", { class: "earlier" }, [
          steps.length > visible.length
            ? h(
                "button",
                {
                  type: "button",
                  onclick: () => {
                    shown += page
                    render()
                  },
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

  function stage(now: Scope | undefined): Drawn {
    const views = now ? viewsOf(now) : []
    return h(
      "div",
      {
        class: "stage",
        onclick: (event: MouseEvent) => {
          const found = spotAt(event.target)
          if (dragged?.moved) return
          if (found) focus.set(found.path, spotId(found.spot))
          press(found, now)
        },
        onkeydown: (event: KeyboardEvent) => travel(event, { views, now }),
        onpointerover: (event: PointerEvent) => {
          const found = spotAt(event.target)
          if (JSON.stringify(found) === JSON.stringify(hovered)) return
          hovered = found
          later()
        },
        onpointerleave: () => {
          hovered = undefined
          later()
        },
        onpointerdown: grab,
        onpointermove: drag,
        onpointerup: () => drop(views),
        onpointercancel: () => {
          dragged = undefined
          render()
        },
      },
      [
        ...(chosen && !now
          ? [h("p", { class: "empty" }, `${nameOf(chosen)} did not run at this step.`)]
          : []),
        ...(now && !views.length
          ? [
              h(
                "p",
                { class: "empty" },
                "The diagram needs a development build. The steps and the data are complete.",
              ),
            ]
          : []),
        h(
          "div",
          { class: "views" },
          views.map((view) =>
            h("div", { class: "view", "data-path": view.path, "data-key": view.path }, [
              views.length > 1 && h("h2", {}, view.name),
              draw(diagram(view.layout, view.look)),
            ]),
          ),
        ),
      ],
    )
  }
  function scale(by: number | undefined) {
    zoom = by === undefined ? undefined : Math.min(3, Math.max(0.2, scaleOf() * by))
    render()
  }
  let widest = 1
  function scaleOf() {
    if (zoom !== undefined) return zoom
    const room = body.querySelector(".stage")?.clientWidth ?? 0
    // Text that is too small to read helps nobody, so a wide diagram scrolls.
    return room ? Math.min(1, Math.max(0.8, (room - 24) / widest)) : 1
  }

  type View = {
    readonly path: string
    readonly name: string
    readonly graph: Graph
    readonly cards: readonly Card[]
    readonly layout: Layout
    readonly look: Look
  }
  function viewsOf(now: Scope): View[] {
    // A region moves with its parent, so they share the screen until one of them is edited.
    const regions = editing ? [] : regionsOf(now).filter(({ over }) => !over)
    // A machine of one state only holds its regions, so they come first.
    const scopes = now.model?.states.length === 1 ? [...regions, now] : [now, ...regions]
    const drawn = scopes.flatMap((scope) => {
      if (!scope.model) return []
      const draft = editing?.desk.draft
      const made = draft
        ? arranged(draft, () => [draft.graph, draft.source])
        : arranged(scope.model, () => [outline(scope.model!)])
      return [{ scope, draft, ...made }]
    })
    widest = Math.max(1, ...drawn.map(({ layout }) => layout.width))
    const ratio = scaleOf()
    return drawn.map(({ scope, draft, graph, cards, layout }) => {
      const path = pathOf(scope)
      const own = (pick: Picked | undefined) => (pick?.path === path ? pick.spot : undefined)
      const { state } = scope.read()
      const work = new Map<string, Job>()
      for (const job of jobs(scope)) {
        const name = job.name.replace(/\[.*$/, "")
        if (!work.has(name)) work.set(name, job)
      }
      const known = focus.get(path)
      const spots = cards.flatMap(spotsOf).map(spotId)
      const from = dragged && own(dragged.from)
      const look: Look = {
        label: `Diagram of ${nameOf(chosen!)}${scope.region ? `, region ${scope.name}` : ""}`,
        zoom: ratio,
        // An edit is about the machine, whatever state the app is in.
        active: editing || scope.over === "stop" ? undefined : state,
        taken: editing ? undefined : taken(scope, { chosen: chosen!, at }),
        picked: own(picked),
        hovered: own(hovered),
        focus: known !== undefined && spots.includes(known) ? known : spotId({ card: state }),
        jobs: editing || scope.over ? new Map() : work,
        sends: !!simulation,
        fault: (spot) => (draft && faultOf(draft, spot)?.message) ?? undefined,
        ...(from && dragged!.moved && { drag: { from, over: dragged!.over, at: dragged!.at } }),
      }
      return {
        path,
        name: scope.region ? `Region ${scope.name}` : nameOf(chosen!),
        graph,
        cards,
        layout,
        look,
      }
    })
  }

  function spotAt(target: EventTarget | null): Picked | undefined {
    const found = target instanceof Element ? target.closest("[data-spot]") : null
    const path = found?.closest("[data-path]")?.getAttribute("data-path")
    if (!found || path === null || path === undefined) return undefined
    const [card, item] = JSON.parse(found.getAttribute("data-spot")!) as [string, string?]
    return { path, spot: { card, ...(item !== undefined && { item }) } }
  }

  /** In a simulation, pressing an event sends it. Anything else is picked, to read about it. */
  function press(found: Picked | undefined, now: Scope | undefined) {
    const scope = simulation && found && now && scopeAt(now, found.path)
    const type = found?.spot.item
    if (scope?.model && type !== undefined) {
      const known = moves(now!).find((item) => item.scope === scope && item.type === type)
      const edge = scope.model.edges.find(({ event }) => event === type)
      const internal = (scope.model.internal as readonly string[]).includes(type) || edge?.automatic
      // The state does not take this one, and the history says so.
      if (known || (edge && !internal)) return send(known ?? { scope, type, to: "" })
    }
    picked = found && picked && samePick(found, picked) ? undefined : found
    render()
  }

  /** Arrow keys move between lines and follow wires, so the Tab key leaves the diagram at once. */
  function travel(
    event: KeyboardEvent,
    { views, now }: { views: readonly View[]; now: Scope | undefined },
  ) {
    const found = spotAt(event.target)
    const view = views.find(({ path }) => path === found?.path)
    if (!found || !view) return
    const { spot, path } = found
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      return press(found, now)
    }
    const all = view.cards.flatMap(spotsOf)
    const index = all.findIndex((other) => spotId(other) === spotId(spot))
    const item = view.cards
      .find(({ id }) => id === spot.card)
      ?.items.find(({ key }) => key === spot.item)
    const moves: Record<string, () => Spot | undefined> = {
      ArrowDown: () => all[index + 1],
      ArrowUp: () => all[index - 1],
      Home: () => all[0],
      End: () => all.at(-1),
      ArrowRight: () => (item ? item.to.slice(0, 1).map((card) => ({ card }))[0] : all[index + 1]),
      ArrowLeft: () => {
        if (spot.item !== undefined) return { card: spot.card }
        const wire = view.layout.wires.find(({ to }) => to === spot.card)
        return wire && { card: wire.from, item: wire.event }
      },
    }
    const next = moves[event.key]?.()
    if (!next) return
    event.preventDefault()
    focus.set(path, spotId(next))
    render()
    for (const node of body.querySelectorAll<SVGElement>("[data-spot]")) {
      const here = spotAt(node)
      if (here && samePick(here, { path, spot: next })) node.focus()
    }
  }

  function grab(event: PointerEvent) {
    const found = spotAt(event.target)
    if (event.button !== 0 || found?.spot.item === undefined || !editing?.desk.draft) return
    const start: Point = [event.clientX, event.clientY]
    dragged = { from: found, start, at: start, moved: false }
  }
  function drag(event: PointerEvent) {
    if (!dragged) return
    const { start, from } = dragged
    if (!dragged.moved) {
      if (Math.hypot(event.clientX - start[0], event.clientY - start[1]) < 5) return
      ;(event.currentTarget as Element).setPointerCapture(event.pointerId)
    }
    const svg = body.querySelector<SVGSVGElement>(".view svg")!
    const card = root
      .elementsFromPoint(event.clientX, event.clientY)
      .map((node) => node.closest("[data-card]"))
      .find(Boolean)
      ?.getAttribute("data-card")
    const over = card !== null && card !== undefined && isState(card) ? card : undefined
    dragged = {
      from,
      start,
      over,
      at: toPoint(event, svg),
      moved: true,
    }
    later()
  }
  const isState = (card: string) => !!editing?.desk.draft?.graph.states.includes(card)
  function drop(views: readonly View[]) {
    const last = dragged
    // The click that follows a drag still has to see that it was one.
    setTimeout(() => {
      dragged = undefined
      later()
    })
    if (!last?.moved || !last.over || !editing) return
    const { card, item } = last.from.spot
    const event = item!
    const line = views[0]?.cards
      .find(({ id }) => id === card)
      ?.items.find(({ key }) => key === event)
    const ends = [...(line?.to ?? []), ...(line?.lost ?? [])]
    picked = last.from
    const [to] = ends
    const why = to !== undefined && editing.desk.draft?.source.rows[card]?.events[event]?.pinned[to]
    if (ends.length !== 1)
      notice = `${event} has ${ends.length || "no"} destinations. Choose which one to move on the left.`
    else if (why) notice = why + "."
    else if (to !== last.over)
      return change({ kind: "retarget event", from: card, event, to: to!, next: last.over })
    render()
  }

  function edit(scope: Scope) {
    const { model } = scope
    if (!model) return
    const known =
      desks.get(model) ??
      desk(outline(model), {
        url: `http://127.0.0.1:${port}/`,
        changed: later,
        signal: closing.signal,
      })
    desks.set(model, known)
    editing = { desk: known, fresh: false }
    picked = { path: pathOf(scope), spot: { card: scope.read().state } }
    known.ask()
  }
  function change(edit: Edit) {
    notice = undefined
    editing!.desk.make(edit)
    if (edit.kind === "rename state")
      picked = {
        path: pathOf(chosen!),
        spot: { card: edit.state.replace(/[^.]*$/, "") + edit.name },
      }
    if (edit.kind === "remove state" || edit.kind === "remove event") picked = undefined
    // What was added is what the reader looks at next.
    if (edit.kind === "add state")
      picked = {
        path: pathOf(chosen!),
        spot: { card: edit.from.replace(/[^.]*$/, "") + edit.state },
      }
    if (edit.kind === "add event")
      picked = { path: pathOf(chosen!), spot: { card: edit.from, item: edit.event } }
    editing!.fresh = false
    render()
  }

  function pick(spot: Spot) {
    picked = { path: pathOf(chosen!), spot }
    render()
  }
  const edits = (now: NonNullable<typeof editing>): Drawn =>
    h(
      "section",
      { class: "part form", "aria-label": "Edit" },
      editor(now.desk, {
        port,
        picked: picked?.spot,
        pick,
        change,
        fresh: now.fresh,
        renew(fresh) {
          now.fresh = fresh
          render()
        },
      }),
    )

  function details(now: Scope | undefined): Drawn[] {
    const differs = simulation?.run.differs
    const alert = [
      notice,
      extras.find(({ scope }) => scope === chosen?.log.root)?.differs,
      differs &&
        `The copy could not repeat what the actor did, so it stands before that: ${differs}.`,
    ].filter((text) => !!text) as string[]
    const head = alert.map((text) => h("p", { role: "alert", class: "alert" }, text))
    if (!now) return head
    if (editing)
      return [
        ...head,
        ...changes(editing.desk, {
          reloaded: !!editing.reloaded,
          pick,
          save() {
            leave(nameOf(chosen!))
            editing!.desk.write()
          },
        }),
      ]
    const steps = entriesOf(chosen!)
    const last =
      at ??
      [...steps]
        .reverse()
        .find(({ kind }) => kind === "step" || kind === "late" || kind === "error")
    const spot = picked && forecasted(now, { at, picked })
    return [
      ...head,
      ...(simulation && simulation.run.since === entriesOf(simulation.run.root).at(-1)
        ? [
            h(
              "p",
              { class: "ask" },
              "A copy: your app stays where it is, and no service runs. Timers fire when you press them.",
            ),
          ]
        : []),
      ...(spot ?? []),
      ...(last
        ? [
            h("h2", {}, at ? "This step" : "Last step"),
            ...why(last, { chosen: chosen!, at }),
            ...(simulation && last.cause !== undefined && last.event?.data === undefined
              ? [
                  h(
                    "p",
                    { class: "ask" },
                    "It carried no data. Step back, and add data next to the event.",
                  ),
                ]
              : []),
          ]
        : [
            h(
              "p",
              {},
              simulation
                ? "Press an event on the left or in the diagram."
                : "Use your app, and each step appears here. Or press Simulate to try events on a copy.",
            ),
          ]),
      h("h2", {}, at ? "After this step" : "Now"),
      h("p", {}, headline(now) + "."),
      ...(at || !now.over ? [] : [h("p", {}, waits(now)!)]),
      ...work(now),
    ]
  }
  let seen = ""
  /** Bring what changed into view, inside the panel only. */
  function settle() {
    const list = body.querySelector<HTMLElement>("ol[role=listbox]")
    const last = list?.lastElementChild?.id ?? ""
    const state = body.querySelector<SVGElement>(".card.active")
    const mark = `${last} ${state?.getAttribute("data-key") ?? ""}`
    if (mark === seen) return
    seen = mark
    if (list && !at) list.scrollTop = list.scrollHeight
    const stage = body.querySelector<HTMLElement>(".stage")
    if (!stage || !state || dragged) return
    const [inner, outer] = [state.getBoundingClientRect(), stage.getBoundingClientRect()]
    const behavior = calm.matches ? "auto" : "smooth"
    const by = (low: number, high: number, from: number, to: number) =>
      low < from ? low - from - 16 : high > to ? Math.min(high - to + 16, low - from) : 0
    const left = by(inner.left, inner.right, outer.left, outer.right)
    const top = by(inner.top, inner.bottom, outer.top, outer.bottom)
    if (left || top) stage.scrollBy?.({ left, top, behavior })
  }

  render()
  return {
    play,
    close() {
      closing.abort()
      watchers.delete(later)
      clearInterval(clock)
      cancelAnimationFrame(frame)
      resized.disconnect()
      host.remove()
    },
  }
}

const modes: Record<Mode, string> = {
  Inspect: "Follow the running app",
  Simulate: "Try events on a copy, from the moment on screen",
  Edit: "Change the machine in its source file",
}

const isolated = [
  "keydown",
  "keyup",
  "keypress",
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "focusin",
  "focusout",
  "input",
  "change",
  "submit",
  "wheel",
]
const spotsOf = ({ id, items }: Card): Spot[] => [
  { card: id },
  ...items.map(({ key }) => ({ card: id, item: key })),
]
const keyOf = (scope: Scope, type: string) => pathOf(scope) + " " + type
const samePick = (a: Picked, b: Picked) => a.path === b.path && spotId(a.spot) === spotId(b.spot)

/** The path of an actor below another one. */
function relative(scope: Scope, above: Scope) {
  const whole = pathOf(scope)
  const prefix = pathOf(above)
  return prefix && whole.startsWith(prefix) ? whole.slice(prefix.length + 3) : whole
}

const place = "fsm-visual-edit"
/** The actor whose machine was saved just before the page reloaded. */
function left(): string | undefined {
  try {
    const name = sessionStorage.getItem(place) ?? undefined
    sessionStorage.removeItem(place)
    return name
  } catch {
    return undefined
  }
}
function leave(name: string) {
  try {
    sessionStorage.setItem(place, name)
  } catch {
    // The next page starts in Inspect.
  }
}

type Kept = { folded: boolean; height: number }
function remembered(): Kept {
  try {
    const { folded, height } = JSON.parse(localStorage.getItem(memory) ?? "{}") as Partial<Kept>
    return { folded: folded === true, height: typeof height === "number" ? height : 55 }
  } catch {
    return { folded: false, height: 55 }
  }
}
function remember(kept: Kept) {
  try {
    localStorage.setItem(memory, JSON.stringify(kept))
  } catch {
    // A page without storage forgets.
  }
}
