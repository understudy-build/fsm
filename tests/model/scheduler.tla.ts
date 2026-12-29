import { broken, first, limit, step, type Action, type Event, type World } from "./scheduler.ts"

// `pnpm test:model` takes every action in every situation that it can reach, and checks the
// exported rules in each one.

let world: World = first
/** The rule about two situations in a row that a step broke. */
let fault = ""

function take(action: Action) {
  const next = step(world, action)
  if (next.calls.length > limit) return
  fault = broken(world, next)
  world = next
}
export const send = (event: Event, follow: boolean) => take({ type: "send", event, follow })
/** Click on a screen that still shows an earlier view. */
export const sendOld = (event: Event) => take({ type: "sendOld", event })
export const reply = (call: 0 | 1 | 2, ok: boolean) => take({ type: "reply", call, ok })
export const turn = () => take({ type: "turn" })
export const echo = (event: Event) => take({ type: "echo", event })
export const keepView = () => take({ type: "keepView" })
export const pause = () => take({ type: "pause" })
export const resume = () => take({ type: "resume" })
export const stop = () => take({ type: "stop" })

const live = () => world.calls.filter(({ n, reply: sent }) => n !== "aborted" && sent === "none")

export const noStepBreaksARule = () => fault === ""
export const oneCallAtATime = () => live().length <= 1
export const runsOnlyWhatTheStateAsksFor = () =>
  live().every(({ n }) => world.mode === "running" && world.state === "busy" && n === world.n)
export const startsWhatTheStateAsksFor = () =>
  world.mode !== "running" ||
  world.state !== "busy" ||
  world.run === "started" ||
  world.run === "done"
export const stopLeavesNothing = () =>
  world.mode !== "stopped" || (live().length === 0 && world.promise !== "pending")
/** Whoever waits for a promise waits for a reply, or for a subscriber that lets the run start. */
export const everyPromiseCanSettle = () => {
  if (world.promise !== "pending") return true
  const awake = world.mode === "paused" ? step(world, { type: "resume" }) : world
  const answered = step(awake, { type: "reply", call: awake.calls.length - 1, ok: true })
  return step(answered, { type: "turn" }).promise !== "pending"
}
