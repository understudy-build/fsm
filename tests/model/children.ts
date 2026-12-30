// How an actor runs two children, each with a task. children.tla.ts checks the rules in every
// situation, and children.test.ts takes the same steps on a real actor.
//
//   idle    open -> active, skip -> active with a first child that starts in `ended`
//   active  open -> active, touch: stay, close -> idle
//           first:  child, ended -> idle
//           second: child, ended: stay
//
//   Each child:
//   loading go -> loading, end -> ended
//           load: task, done -> ended, fail -> rest
//   rest    go -> loading, end -> ended

export type Event = "open" | "skip" | "touch" | "close"
export type Name = "first" | "second"
export type Place = "loading" | "rest"
/** `ended` has closed. `none` waits for a subscriber if its parent is active. */
export type Child = "none" | Place | "ended"
export type Outcome = "done" | "failed" | "cancelled" | "stopped"
export type Call = {
  readonly name: Name
  readonly aborted: boolean
  /** A reply crosses a promise before the child sees it, so a commit can still overtake it. */
  readonly reply: "none" | "ok" | "error"
}
export type World = {
  readonly mode: "running" | "paused" | "stopped"
  readonly state: "idle" | "active"
  /** `skip` came during a pause, so the first child has yet to start in `ended`. */
  readonly skipped: boolean
  readonly first: Child
  readonly second: Child
  /** The live calls and the last aborted one. A reply moves its call to the end. */
  readonly calls: readonly Call[]
  /**
   * The promise of one `go` to the first child. Once it settled, a turn reports what it says before
   * anything else happens. A situation without a promise allows the rest.
   */
  readonly promise: "none" | "pending" | Outcome
  /** What a subscriber of a child sends to the parent when it hears of the next commit. */
  readonly echo: "none" | "open" | "close"
}
export type Action =
  | { readonly type: "send"; readonly event: Event }
  | { readonly type: "go" | "end"; readonly name: Name }
  | { readonly type: "reply"; readonly call: number; readonly ok: boolean }
  | { readonly type: "echo"; readonly event: "open" | "close" }
  | { readonly type: "turn" | "pause" | "resume" | "stop" }
/** A call, or a commit that a subscriber heard of. */
export type Entry = {
  readonly who: "parent" | Name | "call first" | "call second"
  readonly state: "idle" | "active" | Child
}
export type Step = {
  readonly world: World
  /** What happened, in order. */
  readonly log: readonly Entry[]
  /** What a turn heard from the promise. */
  readonly outcome: "none" | Outcome
}
type Draft = Pick<Step, "world" | "log">

export const first: World = {
  mode: "running",
  state: "idle",
  skipped: false,
  first: "none",
  second: "none",
  calls: [],
  promise: "none",
  echo: "none",
}

const put = (world: World, name: Name, child: Child): World =>
  name === "first" ? { ...world, first: child } : { ...world, second: child }

/** Abort the call of a child. Whoever waits for it gets the reason. */
function abort(world: World, name: Name, outcome: "cancelled" | "stopped"): World {
  const calls = world.calls.map((call) => (call.name === name ? { ...call, aborted: true } : call))
  const settles = name === "first" && world.promise === "pending"
  return { ...world, calls, promise: settles ? outcome : world.promise }
}
/** The parent leaves the state that owns the children. */
const close = (world: World): World => ({
  ...abort(abort(world, "first", "stopped"), "second", "stopped"),
  first: "none",
  second: "none",
  skipped: false,
})

function heard({ world, log }: Draft, who: "parent" | Name): Draft {
  // Only a pause leaves the parent without a subscriber. Those of a child stay.
  if (who === "parent")
    return world.mode === "running"
      ? { world, log: [...log, { who, state: world.state }] }
      : { world, log }
  return { world, log: [...log, { who, state: world[who] }] }
}

function call({ world, log }: Draft, name: Name): Draft {
  const live = world.calls.some((item) => item.name === name && !item.aborted)
  if (world[name] !== "loading" || live) return { world, log }
  return {
    world: { ...world, calls: [...world.calls, { name, aborted: false, reply: "none" }] },
    log: [...log, { who: name === "first" ? "call first" : "call second", state: "loading" }],
  }
}
const launch = ({ world, log }: Draft, name: Name): Draft =>
  call({ world: world[name] === "none" ? put(world, name, "loading") : world, log }, name)
/** Start what the parent asks for, one child after the other. */
function begin(draft: Draft): Draft {
  const { world } = draft
  if (world.mode !== "running" || world.state !== "active") return draft
  // The first child ends as it starts. The parent leaves before it starts the second one.
  if (world.skipped)
    return heard({ world: { ...close(world), state: "idle" }, log: draft.log }, "parent")
  return launch(launch(draft, "first"), "second")
}

export function answer(world: World, action: Action): "accepted" | "ignored" | "stale" {
  if (world.mode === "stopped") return "stale"
  if (action.type !== "send" || world.state === "active") return "accepted"
  return action.event === "open" || action.event === "skip" ? "accepted" : "ignored"
}

/** The parent takes one event. */
function send({ world, log }: Draft, event: Event): Draft {
  if (event === "touch") return begin(heard({ world, log }, "parent"))
  const next: World = {
    ...close(world),
    state: event === "close" ? "idle" : "active",
    skipped: event === "skip",
  }
  return begin(heard({ world: next, log }, "parent"))
}

/** A child takes one step. Its subscribers hear of it before its parent does. */
function move({ world, log }: Draft, name: Name, to: "loading" | "rest" | "ended"): Draft {
  const placed = put(abort(world, name, "cancelled"), name, to)
  const follows = name === "first" && to === "loading" && world.promise === "none"
  const next = heard({ world: follows ? { ...placed, promise: "pending" } : placed, log }, name)
  const { echo } = next.world
  // The parent leaves or enters again, which closes the child before it can finish.
  if (echo !== "none") return send({ world: { ...next.world, echo: "none" }, log: next.log }, echo)
  if (to !== "ended") return world.mode === "running" ? call(next, name) : next
  if (name === "second") return begin(heard(next, "parent"))
  return heard({ world: { ...close(next.world), state: "idle" }, log: next.log }, "parent")
}

/** Deliver one reply. A closed child has no use for it. */
function deliver(draft: Draft): Draft {
  const { world, log } = draft
  const index = world.calls.findIndex(({ reply }) => reply !== "none")
  const found = world.calls[index]
  if (!found) return draft
  const next: World = { ...world, calls: world.calls.filter((_, at) => at !== index) }
  if (found.aborted) return { world: next, log }
  const done = found.reply === "ok"
  const settles = found.name === "first" && world.promise === "pending"
  return move(
    { world: settles ? { ...next, promise: done ? "done" : "failed" } : next, log },
    found.name,
    done ? "ended" : "rest",
  )
}

/** Whether the action has a meaning in this situation. */
export function allowed(world: World, action: Action): boolean {
  if (world.promise !== "none" && world.promise !== "pending") return action.type === "turn"
  switch (action.type) {
    case "send":
      return true
    case "go":
    case "end":
      return world[action.name] === "loading" || world[action.name] === "rest"
    case "reply": {
      const found = world.calls[action.call]
      return found !== undefined && found.reply === "none"
    }
    case "turn":
      return world.calls.some(({ reply }) => reply !== "none")
    case "echo":
      return world.echo === "none" && (world.first !== "none" || world.second !== "none")
    case "pause":
      return world.mode === "running"
    case "resume":
      return world.mode === "paused"
    case "stop":
      return world.mode !== "stopped"
  }
}

function act(world: World, action: Action): Draft {
  const at: Draft = { world, log: [] }
  switch (action.type) {
    case "send":
      return answer(world, action) === "accepted" ? send(at, action.event) : at
    case "go":
      return move(at, action.name, "loading")
    case "end":
      return move(at, action.name, "ended")
    case "reply": {
      const found = world.calls[action.call]!
      const others = world.calls.filter((_, index) => index !== action.call)
      const calls: Call[] = [...others, { ...found, reply: action.ok ? "ok" : "error" }]
      return { world: { ...world, calls }, log: [] }
    }
    case "turn":
      // Two live calls and an aborted one.
      return deliver(deliver(deliver(at)))
    case "echo":
      return { world: { ...world, echo: action.event }, log: [] }
    case "pause":
      return {
        world: {
          ...abort(abort(world, "first", "cancelled"), "second", "cancelled"),
          mode: "paused",
        },
        log: [],
      }
    case "resume":
      return begin({ world: { ...world, mode: "running" }, log: [] })
    case "stop":
      return { world: { ...close(world), mode: "stopped", echo: "none" }, log: [] }
  }
}
export function step(before: World, action: Action): Step {
  const { world, log } = allowed(before, action) ? act(before, action) : { world: before, log: [] }
  const { calls, promise } = world
  // Older aborted calls can only repeat the last one.
  const kept = calls.filter(
    ({ aborted }, index) => !aborted || !calls.some((later, at) => at > index && later.aborted),
  )
  const next = { ...world, calls: kept }
  if (action.type !== "turn" || promise === "none" || promise === "pending")
    return { world: next, log, outcome: "none" }
  return { world: { ...next, promise: "none" }, log, outcome: promise }
}

const names: readonly Name[] = ["first", "second"]
export const actions: readonly Action[] = [
  { type: "send", event: "open" },
  { type: "send", event: "skip" },
  { type: "send", event: "touch" },
  { type: "send", event: "close" },
  ...names.flatMap((name): Action[] => [
    { type: "go", name },
    { type: "end", name },
  ]),
  // Two live calls and an aborted one.
  ...[0, 1, 2].flatMap((call): Action[] => [
    { type: "reply", call, ok: true },
    { type: "reply", call, ok: false },
  ]),
  { type: "echo", event: "open" },
  { type: "echo", event: "close" },
  { type: "turn" },
  { type: "pause" },
  { type: "resume" },
  { type: "stop" },
]
