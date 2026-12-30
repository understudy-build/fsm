import {
  allowed,
  answer,
  first,
  step,
  type Action,
  type Event,
  type Step,
  type World,
} from "./timers.ts"

// `pnpm test:model` takes every action in every situation that it can reach, and checks the
// exported rules in each one. The three stopwatches follow the actions and commits alone, so they
// tell when a timer must fire without a look at the clock of the model.

let world: World = first
/** The rule about one step that it broke. */
let fault = ""
/** Since the last accepted public event, or since the actor resumed. */
let quiet = 0
/** Since `blink` last got a new key, a new visit or a new subscriber. */
let steady = 0
/** Until the timestamp that the last `open` or `extend` set. */
let until = 0

function take(action: Action) {
  if (!allowed(world, action)) return
  const next = step(world, action)
  const time = action.type === "advance" ? action.ms : 0
  const open = next.world.state === "open" && next.world.mode === "running"
  const sent = events(world, action, next)
  const loud = sent.length > 0 || action.type === "resume"
  const fresh = action.type === "resume" || sent.includes("open") || sent.includes("edit")
  const dated = sent.includes("open") || sent.includes("extend")
  fault = broken(world, action, next)
  // An overdue deadline fires before time moves on, and so does what a subscriber sends then.
  const early = world.state === "open" && until === 0
  const since = early ? time : 0
  quiet = !open ? 0 : loud ? since : quiet + time
  steady = !open || next.world.blinked ? 0 : fresh ? since : steady + time
  until =
    next.world.state !== "open" || next.world.mode === "stopped"
      ? 0
      : dated
        ? 3 - since
        : Math.max(0, until - time)
  world = next.world
}
/** The public events that the step accepted. */
function events(before: World, action: Action, { world: after, log }: Step): Event[] {
  const own: Event[] =
    action.type === "send" && answer(before, action.event) === "accepted" ? [action.event] : []
  const spent = before.echo !== "none" && log.some(({ by }) => by === "subscriber")
  return spent && after.echo === "none" ? [...own, before.echo as Event] : own
}
export const send = (event: Event) => take({ type: "send", event })
export const advance = (ms: 0 | 1) => take({ type: "advance", ms })
export const reply = (ok: boolean) => take({ type: "reply", ok })
export const echo = (event: Event) => take({ type: "echo", event })
export const late = () => take({ type: "late" })
export const pause = () => take({ type: "pause" })
export const resume = () => take({ type: "resume" })
export const stop = () => take({ type: "stop" })

function broken(before: World, action: Action, { world: after, log }: Step): string {
  const rang = log.filter(({ by }) => by === "clock")
  const time = action.type === "advance" ? action.ms : 0
  if (rang.length > 0 && (before.mode !== "running" || before.state !== "open"))
    return "a timer fires in its own visit only"
  if (rang.some(({ state }) => state === "idle") && quiet + time !== 2)
    return "a debounce fires after its full delay without a public event"
  if (rang.some(({ state }) => state === "closed") && until > time)
    return "a deadline waits for its timestamp"
  if (rang.some(({ state }) => state === "open") && (before.blinked || steady + time !== 2))
    return "a timer fires once per key, after its full delay"
  const left = log.findIndex(({ state }) => state !== "open")
  if (left >= 0 && log.slice(left + 1).some(({ by }) => by === "clock"))
    return "a timer that is due does not fire once another one has left the state"
  if (action.type === "late" && (log.length > 0 || after.clock.length !== before.clock.length))
    return "a late reply changes nothing"
  if (before.mode === "stopped" && (after.mode !== "stopped" || log.length > 0))
    return "a stop is final"
  return ""
}

const armed = (name: string) => world.clock.filter((timer) => timer.name === name).length

export const noStepBreaksARule = () => fault === ""
export const onlyAnOpenStateHasTimers = () =>
  world.clock.length === 0 || (world.mode === "running" && world.state === "open")
export const everyTimerRuns = () =>
  world.mode !== "running" ||
  world.state !== "open" ||
  (armed("quiet") === 1 && armed("limit") === 1 && armed("blink") === (world.blinked ? 0 : 1))
/** The actor would still be open if a timer had missed its moment. */
export const noTimerIsLate = () =>
  world.mode !== "running" || world.state !== "open" || (quiet < 2 && steady < 2)
export const aPauseKeepsTheDeadline = () =>
  world.state !== "open" || world.mode === "stopped" || world.until === until
export const stopLeavesNothing = () =>
  world.mode !== "stopped" || (world.clock.length === 0 && world.load !== "started")
