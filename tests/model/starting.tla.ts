import {
  first,
  step,
  type Action,
  type Deed,
  type Event,
  type Name,
  type Step,
  type World,
} from "./starting.ts"

// `pnpm test:model` takes every action in every situation that it can reach, and checks the
// exported rules in each one.

let world: World = first
/** The rule about one step that it broke. */
let fault = ""

function take(action: Action) {
  const next = step(world, action)
  fault = broken(world, action, next)
  world = next.world
}
export const send = (event: Event, follow: boolean) => take({ type: "send", event, follow })
export const reply = (call: 0 | 1 | 2, ok: boolean) => take({ type: "reply", call, ok })
export const plan = (by: Name, does: Deed) => take({ type: "plan", by, does })
export const pause = () => take({ type: "pause" })
export const resume = () => take({ type: "resume" })
export const stop = () => take({ type: "stop" })

function broken(before: World, action: Action, { world: after, log, outcome }: Step): string {
  const spoke = before.by !== "nobody" && after.by === "nobody" && action.type !== "stop"
  const at = log.findIndex(({ who }) => who === before.by)
  const next = log[at + 1]
  if (spoke && (before.does === "pause" || before.does === "stop") && next)
    return "nothing starts after a service that paused or stopped the actor"
  if (spoke && before.does !== "pause" && before.does !== "stop" && !(next && next.who === "actor"))
    return "what a service sends is delivered before the next service starts"
  const surprised = log.some((entry, index) => {
    const known = index === 0 ? before : log[index - 1]!
    return entry.who !== "actor" && (known.state !== "busy" || known.n !== entry.n)
  })
  if (surprised) return "a service starts for the state that subscribers heard of last"
  const stays = log.every(({ state }) => state === "busy") && after.mode === before.mode
  const entered =
    before.state === "idle" ||
    (action.type === "send" && action.event === "start") ||
    (spoke && before.does === "start")
  if (stays && !entered && before.first !== "none" && log.some(({ who }) => who === "first"))
    return "a task whose key stays does not start again"
  if (before.promise === "pending" && after.promise === "none" && outcome === "none")
    return "whoever waits hears the outcome"
  if (outcome === "stopped" && after.mode !== "stopped")
    return "a promise says stopped after a stop only"
  if (action.type === "stop" && before.promise === "pending" && outcome !== "stopped")
    return "a stop tells whoever waits"
  if (before.mode === "stopped" && (after.mode !== "stopped" || log.length > 0))
    return "a stop is final"
  return ""
}

const live = (name: Name) =>
  world.calls.filter((call) => call.name === name && call.n !== "aborted")

export const noStepBreaksARule = () => fault === ""
export const oneCallPerTask = () => live("first").length <= 1 && live("second").length <= 1
export const runsOnlyWhatTheStateAsksFor = () =>
  world.calls.every(
    ({ n }) => n === "aborted" || (world.mode === "running" && world.state === "busy"),
  ) && live("second").every(({ n }) => n === world.n)
/** A service that interrupts the start delays the others, and loses none. */
export const startsWhatTheStateAsksFor = () =>
  world.mode !== "running" ||
  world.state !== "busy" ||
  ((world.first === "done" || live("first").length === 1) &&
    (world.second === "done" || live("second").length === 1))
export const everyPromiseCanSettle = () =>
  world.promise !== "pending" ||
  live("second").length === 1 ||
  (world.mode === "paused" && world.second === "reserved")
