import {
  allowed,
  first,
  step,
  type Action,
  type Entry,
  type Event,
  type Name,
  type Step,
  type World,
} from "./children.ts"

// `pnpm test:model` takes every action in every situation that it can reach, and checks the
// exported rules in each one.

let world: World = first
/** The rule about one step that it broke. */
let fault = ""

function take(action: Action) {
  if (!allowed(world, action)) return
  const next = step(world, action)
  fault = broken(world, action, next)
  world = next.world
}
export const send = (event: Event) => take({ type: "send", event })
export const go = (name: Name) => take({ type: "go", name })
export const end = (name: Name) => take({ type: "end", name })
export const reply = (call: 0 | 1 | 2, ok: boolean) => take({ type: "reply", call, ok })
export const echo = (event: "open" | "close") => take({ type: "echo", event })
export const turn = () => take({ type: "turn" })
export const pause = () => take({ type: "pause" })
export const resume = () => take({ type: "resume" })
export const stop = () => take({ type: "stop" })

function broken(before: World, action: Action, { world: after, log, outcome }: Step): string {
  const finishes = log.every(
    ({ state }, index) =>
      state !== "ended" || (isParent(log[index + 1]) && !isParent(log[index + 2])),
  )
  // A paused parent has no subscriber that would hear of it.
  if (before.mode === "running" && !finishes)
    return "a child finishes once, and not at all if its parent closed it first"
  const early = log.some(({ who }, index) => {
    const parents = log.slice(0, index).filter(isParent)
    const last = parents[parents.length - 1]
    return (
      (who === "call first" || who === "call second") &&
      (last ? last.state : before.state) !== "active"
    )
  })
  if (early) return "no child starts once the parent has left"

  const sends = action.type === "send" && action.event !== "touch"
  const echoes = before.echo !== "none" && after.echo === "none"
  if (
    !sends &&
    !echoes &&
    before.second === "ended" &&
    after.state === "active" &&
    after.second !== "ended" &&
    action.type !== "stop"
  )
    return "a finished child stays closed until its parent enters again"
  const moved = after.first !== before.first || after.second !== before.second
  if (action.type === "pause" && (moved || log.length > 0)) return "a pause keeps every child"
  if (action.type === "send" && action.event === "touch" && before.first !== "none" && moved)
    return "a parent that stays keeps its children"
  if (
    action.type === "turn" &&
    before.calls.every(({ aborted, reply: sent }) => aborted || sent === "none") &&
    log.length > 0
  )
    return "a child ignores the reply of an aborted call"

  const says = action.type === "turn" ? outcome : after.promise
  if (before.promise === "pending" && (sends || action.type === "stop") && says !== "stopped")
    return "a child that its parent closes says stopped"
  if (
    before.promise === "pending" &&
    (action.type === "pause" ||
      ((action.type === "go" || action.type === "end") && action.name === "first")) &&
    says !== "cancelled"
  )
    return "a child that moves on or pauses says cancelled"
  if (before.mode === "stopped" && (after.mode !== "stopped" || log.length > 0))
    return "a stop is final"
  return ""
}
function isParent(entry: Entry | undefined) {
  return entry !== undefined && entry.who === "parent"
}

const live = (name: Name) => world.calls.filter((call) => call.name === name && !call.aborted)
const running = () => world.mode === "running" && world.state === "active"

export const noStepBreaksARule = () => fault === ""
export const aClosedChildLeavesNoWork = () =>
  (live("first").length === 0 || (running() && world.first === "loading")) &&
  (live("second").length === 0 || (running() && world.second === "loading"))
export const anOpenChildRunsOnce = () =>
  !running() ||
  (live("first").length === (world.first === "loading" ? 1 : 0) &&
    live("second").length === (world.second === "loading" ? 1 : 0))
export const anActiveParentHasItsChildren = () =>
  !running() || (world.first !== "none" && world.first !== "ended" && world.second !== "none")
export const nobodyElseHasChildren = () =>
  (world.mode !== "stopped" && world.state === "active") ||
  (world.first === "none" && world.second === "none")
export const everyPromiseCanSettle = () =>
  world.promise !== "pending" ||
  live("first").length === 1 ||
  (world.mode === "paused" && world.first === "loading")
