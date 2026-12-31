import {
  begin,
  entriesOf,
  headline,
  jobs,
  outline,
  pathOf,
  rewind,
  stepsOf,
  waits,
} from "../facts.js"
import { record, type Recording } from "../inspect.js"
import { handle, running, scopeOf, watchers, type Entry, type Scope } from "../journal.js"
import { reproduce } from "../reproduce.js"
import type { RuntimeModel } from "../transition.js"
import { desk, type Desk } from "./desk.js"
import type { Spot } from "./diagram.js"
import { fill, h, type Drawn } from "./dom.js"
import { events } from "./events.js"
import { changes, editor } from "./forms.js"
import type { Edit } from "./graph.js"
import { branches, history } from "./history.js"
import { leave, left, remember, remembered } from "./memory.js"
import type { Mode } from "./mode.js"
import { find, forecasted, why, work, type Picked } from "./moment.js"
import { roster, type Extra } from "./roster.js"
import { copy, make, scopeIn, type Move, type Run, type Simulation } from "./simulation.js"
import { stages } from "./stage.js"
import { css } from "./style.js"
import { tree, veil } from "./value.js"

export type Options = {
  /** The port of `fsm-visual`, the tool that edits source files. */
  readonly port: number
  readonly scope?: Scope | undefined
}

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
  let shown = page
  let mode: Mode = { kind: "Inspect" }
  /** The page can reload as soon as the file changes, so the next one goes on from here. */
  let resumed = left()
  /** Edits that are not saved outlive a visit to another mode or actor. */
  const desks = new WeakMap<RuntimeModel, Desk>()
  const closing = new AbortController()
  let notice: string | undefined
  /** The parts of the data that a reader opened, secrets included. */
  const open = new Set<string>()
  const folds = {
    has: (path: string) => open.has(path),
    toggle(path: string) {
      if (!open.delete(path)) open.add(path)
      render()
    },
  }

  const { apps, copies, nameOf, actors } = roster(extras)
  const { dataOf, next } = events({ send, pick, render, later })
  const diagrams = stages({
    root,
    body,
    sight: () => ({ chosen, at, picked, mode }),
    nameOf,
    pick,
    send,
    change,
    render,
    later,
  })
  const { stage, scale, reset } = diagrams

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
    if (at && !entriesOf(scope).includes(at)) at = undefined
    picked = notice = undefined
    reset()
    shown = page
    // Another actor can keep a secret under the same name.
    open.clear()
    if (mode.kind === "Edit") {
      mode = { kind: "Inspect" }
      edit(scope)
    }
    render()
  }
  function enter(kind: Mode["kind"]) {
    if (kind === mode.kind) return
    left()
    const [scope, moment] = mode.kind === "Simulate" ? [mode.of, mode.at] : [chosen!, at]
    mode = { kind: "Inspect" }
    choose(scope)
    at = kind === "Inspect" ? moment : undefined
    if (kind === "Simulate") simulate(scope, moment)
    else if (kind === "Edit") edit(scope)
    render()
  }
  function repeat(of: Scope, moment: Entry | undefined) {
    const made = copy(of, moment)
    copies.set(made.root, of.log.root)
    return made
  }
  function simulate(of: Scope, moment: Entry | undefined, from = moment) {
    notice = picked = undefined
    try {
      const run = { ...repeat(of, from), name: "Main" }
      mode = { kind: "Simulate", of, at: moment, runs: [run], run }
      follow(mode, { run, scope: of })
    } catch (cause) {
      notice = `This actor cannot be simulated. ${cause instanceof Error ? cause.message : String(cause)}`
    }
    render()
  }
  /** Start a copy at the first step of the machine. The app keeps its state. */
  function restart() {
    const { of, at: moment } = mode.kind === "Simulate" ? mode : { of: chosen!, at }
    simulate(of, moment, entriesOf(of.log.root)[0])
  }
  /** Look at a run, at the same actor when it has it. */
  function follow(simulation: Simulation, { run, scope }: { run: Run; scope: Scope }) {
    simulation.run = run
    let next = scopeIn(run.root, scope) ?? run.root
    // An actor that finished leaves the stage to its parent.
    while (next.above && !next.above.below.has(next)) next = next.above
    if (next !== chosen) {
      reset()
      picked = undefined
    }
    chosen = next
    at = undefined
  }
  function send(move: Move) {
    if (mode.kind !== "Simulate") return
    let data: unknown
    try {
      data = dataOf(move)
    } catch (cause) {
      notice = `The data of ${move.type} is not JSON. ${cause instanceof Error ? cause.message : ""}`
      return render()
    }
    notice = picked = undefined
    const { run, runs } = mode
    let next = run
    if (at && at !== stepsOf(run.root).at(-1)) {
      next = { ...repeat(run.root, at), name: `${runs.length + 1}: ${move.type}` }
      mode.runs = [...runs, next]
    }
    make(next, move, data)
    follow(mode, { run: next, scope: chosen! })
    render()
  }
  /** Show another way that the simulation went. */
  function turn(run: Run) {
    if (mode.kind === "Simulate") follow(mode, { run, scope: chosen! })
    render()
  }
  function pick(next: Picked | undefined, note = notice) {
    picked = next
    notice = note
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
    const back = resumed && apps().find((scope) => nameOf(scope) === resumed)
    if (back) {
      resumed = undefined
      chosen = back
      edit(back, { reloaded: true })
    }
    const list = mode.kind === "Simulate" ? [mode.run.root] : apps()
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
        "data-mode": mode.kind,
        style: `height:${height}vh`,
        onkeydown: (event: KeyboardEvent) => {
          if (event.key === "Escape" && !diagrams.dragging && picked) {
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
            actors(list, { chosen, choose, render }),
            ...(!now
              ? []
              : mode.kind === "Edit"
                ? [edits(mode)]
                : [next(now, mode.kind === "Simulate"), data(now)]),
          ]),
          h("div", { class: "middle" }, [stage(now), controls(steps)]),
          h("div", { class: "side" }, [
            ...(mode.kind === "Edit"
              ? []
              : [
                  history(steps, {
                    chosen,
                    at,
                    shown,
                    branches: mode.kind === "Simulate" && branches(mode, turn),
                    more() {
                      shown += page
                      render()
                    },
                    step,
                    move,
                  }),
                ]),
            h(
              "aside",
              {
                class: "details",
                "aria-label": mode.kind === "Edit" ? "Changes" : "Details",
                tabindex: 0,
              },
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
          (["Inspect", "Simulate", "Edit"] as const).map((kind) =>
            h(
              "button",
              {
                type: "button",
                title: modes[kind],
                "aria-pressed": String(kind === mode.kind),
                onclick: () => enter(kind),
              },
              kind,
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
        mode.kind !== "Edit" &&
        h(
          "button",
          { type: "button", title: "Start again from the first step, on a copy", onclick: restart },
          "Reset",
        ),
      mode.kind !== "Edit" &&
        h("div", { class: "walk", role: "group", "aria-label": "Steps" }, [
          tool("Step back", "‹", {
            disabled: !steps.length || (at ?? steps.at(-1)) === steps[0],
            onclick: () => move(-1),
          }),
          tool("Step forward", "›", { disabled: !at, onclick: () => move(1) }),
          h(
            "button",
            { type: "button", "aria-pressed": String(!at), onclick: () => step(undefined) },
            mode.kind === "Simulate" ? "Latest" : "Live",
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
  function play(model: RuntimeModel, { recording, name }: { recording: Recording; name: string }) {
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
    if (mode.kind === "Simulate") mode = { kind: "Inspect" }
    choose(scope)
  }

  const data = (now: Scope): Drawn | false =>
    now.read().data !== undefined &&
    h("section", { class: "part", "aria-label": "Data" }, [
      h("h2", {}, "Data"),
      tree(now.read().data, folds),
    ])

  function edit(scope: Scope, { reloaded = false } = {}) {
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
    mode = { kind: "Edit", desk: known, fresh: false, reloaded }
    picked = { path: pathOf(scope), spot: { card: scope.read().state } }
    known.ask()
  }
  function change(edit: Edit) {
    if (mode.kind !== "Edit") return
    notice = undefined
    mode.desk.make(edit)
    // What was added is what the reader looks at next.
    if (edit.kind === "rename state") picked = inChosen({ card: beside(edit.state, edit.name) })
    else if (edit.kind === "add state") picked = inChosen({ card: beside(edit.from, edit.state) })
    else if (edit.kind === "add event" || edit.kind === "retarget event")
      picked = inChosen({ card: edit.from, item: edit.event })
    else if (edit.kind === "remove state" || edit.kind === "remove event") picked = undefined
    mode.fresh = false
    render()
  }

  const inChosen = (spot: Spot): Picked => ({ path: pathOf(chosen!), spot })
  const pickSpot = (spot: Spot) => pick(inChosen(spot))
  const edits = (now: Extract<Mode, { kind: "Edit" }>): Drawn =>
    h(
      "section",
      { class: "part form", "aria-label": "Edit" },
      editor(now.desk, {
        port,
        picked: picked?.spot,
        pick: pickSpot,
        change,
        fresh: now.fresh,
        renew(fresh) {
          now.fresh = fresh
          render()
        },
      }),
    )

  function details(now: Scope | undefined): Drawn[] {
    const simulation = mode.kind === "Simulate" && mode
    const differs = simulation && simulation.run.differs
    const alert = [
      notice,
      extras.find(({ scope }) => scope === chosen?.log.root)?.differs,
      differs &&
        `The copy could not repeat what the actor did, so it stands before that: ${differs}.`,
    ].filter((text) => !!text) as string[]
    const head = alert.map((text) => h("p", { role: "alert", class: "alert" }, text))
    if (!now) return head
    if (mode.kind === "Edit") {
      const { desk, reloaded } = mode
      return [
        ...head,
        ...changes(desk, {
          reloaded,
          pick: pickSpot,
          save() {
            leave(nameOf(chosen!))
            desk.write()
          },
        }),
      ]
    }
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
    if (!stage || !state || diagrams.dragging) return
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

/** The name of a state in the group of another. */
const beside = (state: string, name: string) => state.replace(/[^.]*$/, "") + name

const modes: Record<Mode["kind"], string> = {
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
