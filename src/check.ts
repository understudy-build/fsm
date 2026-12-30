import { fireEvent, within, type BoundFunctions, type queries } from "@testing-library/dom"

import type { Actor } from "./actor.js"
import { mount } from "./dom/structure.js"
import { mute } from "./journal.js"
import { structuralKey } from "./key.js"
import type { Machine } from "./machine.js"
import type { Event, Snapshot } from "./model.js"
import { play, type Inputs, type Pending, type SamplesTree, type Simulation } from "./simulate.js"
import type { Tasks, Watches } from "./work.js"

type Click = { readonly kind: "click"; readonly name: string; readonly role: string }
type Input = {
  readonly kind: "input"
  readonly name: string
  readonly role: "textbox" | "searchbox"
  readonly value: string
}

/** Click a named button or enter a value in a named text field. */
export function sample(name: string, options: { role?: Input["role"]; value: string }): Input
export function sample(name: string, options?: { role?: string; value?: never }): Click
export function sample(
  name: string,
  options: { role?: string } | { role?: Input["role"]; value: string } = {},
) {
  return "value" in options
    ? { kind: "input", name, role: options.role ?? "textbox", value: options.value }
    : { kind: "click", name, role: options.role ?? "button" }
}

// Users operate the mounted UI. Only work replies and time come from the simulator.
type Replies<I> = {
  readonly [
    K in keyof I as K extends "events" ? never : keyof I[K] extends never ? never : K
  ]: K extends "children" ? { readonly [N in keyof I[K]]: Replies<I[K][N]> } : I[K]
}
type Work = Omit<SamplesTree, "events" | "children" | "tasks"> & {
  tasks?: SamplesTree["tasks"]
  children?: Record<string, Work>
}
function services(work: Work): SamplesTree {
  const children: Record<string, SamplesTree> = Object.create(null)
  for (const [name, child] of Object.entries(work.children ?? {})) children[name] = services(child)
  const { tasks = {}, progress, watch } = work
  return { events: [], tasks, children, ...(progress && { progress }), ...(watch && { watch }) }
}

type Action<S extends Snapshot, E extends Event, T> =
  | Click
  | Input
  | Exclude<
      Simulation<S, E, never, never, never, Tasks<S, E, T>, Watches<S, T>, T>["trace"][number],
      { kind: "send" | "stop" | "pause" | "resume" }
    >
type Page = BoundFunctions<typeof queries>
type Screen<S extends Snapshot, E extends Event, T> = {
  readonly page: Page
  readonly state: S["state"]
  readonly snapshot: S
  readonly pending: readonly Pending<Tasks<S, E, T>>[]
}
type Rules<S extends Snapshot, E extends Event, T> = Record<
  string,
  (screen: Screen<S, E, T> & { readonly action: Action<S, E, T> | undefined }) => boolean
>
type Report<A> = { readonly schedules: number } & (
  | { readonly status: "checked" }
  | { readonly status: "limited"; readonly reason: "depth" | "maxSchedules" }
  | { readonly status: "crashed"; readonly trace: readonly A[]; readonly cause: unknown }
  | ({ readonly status: "broken"; readonly trace: readonly A[] } & (
      | { readonly kind: "invariant"; readonly invariant: string }
      | { readonly kind: "exit" }
    ))
)

function control(page: Page, action: Click | Input) {
  const node = page.queryByRole(action.role, { name: action.name })
  if (!node || node.matches(":disabled") || node.closest('[inert], [aria-disabled="true"]')) return
  if (action.kind === "input" && node.matches("[readonly]")) return
  return node
}

function operate(page: Page, action: Click | Input) {
  const node = control(page, action)
  if (!node) throw new Error("Cannot replay " + action.kind + " on " + action.name)
  // dispatchEvent can report a listener exception to the window instead of throwing.
  const errors: unknown[] = []
  function failed(event: ErrorEvent) {
    event.preventDefault()
    errors.push(event.error ?? new Error(event.message))
  }
  window.addEventListener("error", failed)
  try {
    if (action.kind === "click") node.click()
    else fireEvent.input(node, { target: { value: action.value } })
  } finally {
    window.removeEventListener("error", failed)
  }
  if (errors.length) throw errors[0]
}

function identify(
  root: HTMLElement,
  runtime: Pick<ReturnType<typeof play>, "situation" | "clock">,
) {
  const situation = runtime.situation()
  // Keys with object identity can keep otherwise indistinguishable task runs alive.
  if (situation.runs.some((run) => run.key !== undefined)) return
  const fields = Array.from(root.querySelectorAll("input,textarea,select,option"), (element) => [
    "value" in element && element.value,
    "checked" in element && element.checked,
    "selected" in element && element.selected,
  ])
  try {
    return structuralKey(
      { situation, now: runtime.clock.now, markup: root.innerHTML, fields },
      () => undefined,
    )
  } catch {
    // When data cannot be compared safely, replay every schedule up to the bound.
    return undefined
  }
}

/**
 * Explore a synchronous screen by replaying the shortest schedules first. Each replay
 * starts with a fresh actor, clock and DOM. Equal simulator situations and rendered
 * controls must have equal futures. Keep workflow state in the supplied session.
 */
export function check<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  options: NoInfer<
    Replies<Inputs<never, Tasks<S, E, T>, Watches<S, T>, T>> & {
      readonly render: (session: Actor<S, Exclude<E, { type: P }>, T, O, R>) => Node
      readonly actions: readonly (Click | Input)[]
      readonly invariants?: Rules<S, E, T>
      /** Every reached screen must have a path to an exit using only user actions. */
      readonly exit?: (screen: Screen<S, E, T>) => boolean
      readonly depth?: number
      readonly maxSchedules?: number
    }
  >,
): Report<Action<S, E, T>> {
  type Step = Action<S, E, T>
  type Trace = readonly Step[]
  type Visit = { trace: Trace; parents: Visit[] }
  const { depth = 8, maxSchedules = 1000 } = options
  for (const n of [depth, maxSchedules])
    if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("Invalid exploration bound")
  const replies = services(options as Work)
  const rules = Object.entries(options.invariants ?? {})
  const queue: { trace: Step[]; parent?: Visit }[] = [{ trace: [] }]
  const seen = new Map<string, Visit>()
  const exits = new Set<Visit>()
  let limit: "depth" | "maxSchedules" | undefined
  let schedules = 0

  function replay({ trace, parent }: (typeof queue)[number]): string | undefined {
    const root = document.createElement("div")
    const runtime = play(model, { history: [] })
    const session = Object.assign(runtime.app, { stop: runtime.view.stop })
    let unmount: (() => void) | undefined
    try {
      document.body.append(root)
      unmount = mount(root, () => options.render(session))
      const page = within(root)
      for (const [index, step] of trace.entries()) {
        if (step.kind === "click" || step.kind === "input") operate(page, step)
        else if (step.kind === "advance") {
          // A zero-delay timeout can follow another deadline at the same instant.
          // A click or a task reply can intervene between the two deliveries.
          runtime.run(step, (cut) => {
            trace[index] = cut
            return true
          })
        } else runtime.run(step)
      }
      const snapshot = session.get()
      const screen = {
        page,
        state: snapshot.state,
        snapshot,
        pending: runtime.view.pending as unknown as readonly Pending<Tasks<S, E, T>>[],
      }
      const action = trace.at(-1)
      // An inert button can leave the situation unchanged and still violate a rule.
      for (const [name, holds] of rules) if (!holds({ ...screen, action })) return name

      const key = identify(root, runtime) ?? "schedule " + schedules
      const previous = seen.get(key)
      const visit: Visit = previous ?? { trace, parents: [] }
      if (parent) visit.parents.push(parent)
      if (previous) return
      seen.set(key, visit)
      if (options.exit?.(screen)) exits.add(visit)

      function add(next: Step) {
        if (trace.length >= depth) limit ??= "depth"
        else if (queue.length >= maxSchedules) limit = "maxSchedules"
        else {
          const user = next.kind === "click" || next.kind === "input"
          queue.push({ trace: [...trace, next], ...(user && { parent: visit }) })
        }
      }
      for (const candidate of options.actions) if (control(page, candidate)) add(candidate)
      runtime.choices(replies, (reply) => add(reply as Step))
      const { now, next } = runtime.clock
      if (next !== undefined) add({ kind: "advance", ms: next - now })
      return
    } finally {
      try {
        unmount?.()
      } finally {
        root.remove()
        runtime.view.stop()
      }
    }
  }

  for (const schedule of queue) {
    if (schedules === maxSchedules) return { status: "limited", reason: "maxSchedules", schedules }
    schedules++
    try {
      // Replaying a search must not populate the inspector with throwaway actors.
      const invariant = mute(() => replay(schedule))
      if (invariant !== undefined)
        return { status: "broken", kind: "invariant", invariant, trace: schedule.trace, schedules }
    } catch (cause) {
      return { status: "crashed", cause, trace: schedule.trace, schedules }
    }
  }
  if (limit) return { status: "limited", reason: limit, schedules }
  if (options.exit) {
    // Walk only incoming user edges, never an unsolicited task or a timeout.
    for (const visit of exits) for (const parent of visit.parents) exits.add(parent)
    for (const visit of seen.values())
      if (!exits.has(visit))
        return { status: "broken", kind: "exit", trace: visit.trace, schedules }
  }
  return { status: "checked", schedules }
}
