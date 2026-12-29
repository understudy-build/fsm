// How an actor runs one task, as a pure function from one situation to the next. scheduler.tla.ts
// checks its rules in every situation, and scheduler.test.ts takes the same steps on a real actor.
//
//   idle  start -> busy { n: 0 }
//   busy  start -> busy, edit: stay with the other n, touch: stay, cancel -> idle
//         load: task with key n, done: stay, fail -> idle

export type Event = "start" | "edit" | "touch" | "cancel"
export type Outcome = "done" | "failed" | "cancelled" | "stopped"
export type Call = {
  /** The key it runs for, until its actor gives up on it. */
  readonly n: 0 | 1 | "aborted"
  /** A reply crosses a promise before the actor sees it, so a send can still overtake it. */
  readonly reply: "none" | "ok" | "error"
}
export type World = {
  readonly mode: "running" | "paused" | "stopped"
  readonly state: "idle" | "busy"
  readonly n: 0 | 1
  /** The run that the state asks for. It has no call until somebody subscribes. */
  readonly run: "none" | "reserved" | "started" | "done"
  /** The calls whose reply the actor has not seen, the latest last. */
  readonly calls: readonly Call[]
  /** The promise of one send, which can be any of them. */
  readonly promise: "none" | "pending" | Outcome
  /** A view that a screen still shows. */
  readonly view: "none" | "current" | "old"
  /** What a subscriber sends when it hears of the next step. */
  readonly echo: "none" | Event
}
export type Action =
  | { readonly type: "send"; readonly event: Event; readonly follow: boolean }
  | { readonly type: "sendOld"; readonly event: Event }
  | { readonly type: "reply"; readonly call: number; readonly ok: boolean }
  | { readonly type: "echo"; readonly event: Event }
  | { readonly type: "turn" | "keepView" | "pause" | "resume" | "stop" }

export const first: World = {
  mode: "running",
  state: "idle",
  n: 0,
  run: "none",
  calls: [],
  promise: "none",
  view: "none",
  echo: "none",
}

const last = (world: World) => world.calls.length - 1
const settle = (world: World, outcome: Outcome): World =>
  world.promise === "pending" ? { ...world, promise: outcome } : world

/** End the run. Its call hears about it, and whoever waits for it gets the reason. */
function drop(world: World, outcome: "cancelled" | "stopped"): World {
  const calls =
    world.run === "started"
      ? world.calls.map((call, index) =>
          index === last(world) ? { ...call, n: "aborted" as const } : call,
        )
      : world.calls
  return { ...(world.run === "done" ? world : settle(world, outcome)), calls, run: "none" }
}
const leave = (world: World): World => ({
  ...world,
  view: world.view === "none" ? "none" : "old",
})

/** Commit one event. Nothing starts yet. */
function commit(world: World, event: Event): World {
  if (world.state === "idle") {
    if (event !== "start") return world
    return { ...leave(world), state: "busy", n: 0, run: "reserved" }
  }
  if (event === "cancel") return { ...leave(drop(world, "cancelled")), state: "idle", n: 0 }
  if (event === "start") return { ...leave(drop(world, "cancelled")), n: 0, run: "reserved" }
  if (event === "edit")
    return { ...drop(world, "cancelled"), n: world.n === 0 ? 1 : 0, run: "reserved" }
  return world.run === "none" ? { ...world, run: "reserved" } : world
}

/** A subscriber hears of the step, and what it sends waits for the step to end. */
function publish(world: World): World {
  if (world.mode !== "running" || world.echo === "none") return world
  const event = world.echo
  // The echo is spent, so the step that it causes has no other.
  return commit({ ...world, echo: "none" }, event)
}
/** The queue is empty: start what the state still asks for. */
function begin(world: World): World {
  if (world.mode !== "running" || world.run !== "reserved") return world
  return {
    ...world,
    run: "started",
    calls: [...world.calls, { n: world.n, reply: "none" }],
  }
}

/** What a send returns. */
export function answer(
  world: World,
  { type, event }: { readonly type: "send" | "sendOld"; readonly event: Event },
): "accepted" | "ignored" | "stale" {
  if (world.mode === "stopped" || (type === "sendOld" && world.view === "old")) return "stale"
  return world.state === "busy" || event === "start" ? "accepted" : "ignored"
}
function send(world: World, event: Event, follow: boolean): World {
  const next = commit(world, event)
  const followed: World =
    follow && next.promise === "none" && next.state === "busy"
      ? { ...next, promise: next.run === "done" ? "done" : "pending" }
      : next
  return begin(publish(followed))
}

/** The replies reach the actor. Only the call of the current run counts. */
function turn(world: World): World {
  const reply = world.run === "started" ? world.calls[last(world)]!.reply : "none"
  const next = { ...world, calls: world.calls.filter((call) => call.reply === "none") }
  if (reply === "none") return next
  if (reply === "ok") return begin(publish({ ...settle(next, "done"), run: "done" }))
  return begin(publish({ ...leave(settle(next, "failed")), state: "idle", n: 0, run: "none" }))
}

/** The next situation, or the same one if the action has no meaning in it. */
export function step(world: World, action: Action): World {
  switch (action.type) {
    case "send":
      if (answer(world, action) !== "accepted") return world
      return send(world, action.event, action.follow)
    case "sendOld":
      if (world.view === "none" || answer(world, action) !== "accepted") return world
      return send(world, action.event, false)
    case "reply": {
      const call = world.calls[action.call]
      if (!call || call.reply !== "none") return world
      const reply = action.ok ? "ok" : "error"
      return {
        ...world,
        calls: world.calls.map((item, index) =>
          index === action.call ? { ...item, reply } : item,
        ),
      }
    }
    case "turn":
      return turn(world)
    case "echo":
      if (world.mode !== "running" || world.echo !== "none") return world
      return { ...world, echo: action.event }
    case "keepView":
      return world.mode === "stopped" || world.view !== "none"
        ? world
        : { ...world, view: "current" }
    case "pause":
      if (world.mode !== "running") return world
      return {
        ...(world.run === "done" ? world : drop(world, "cancelled")),
        mode: "paused",
        // The subscriber that would send it has left.
        echo: "none",
      }
    case "resume": {
      if (world.mode !== "paused") return world
      const run = world.state === "busy" && world.run === "none" ? "reserved" : world.run
      return begin({ ...world, mode: "running", run })
    }
    case "stop":
      if (world.mode === "stopped") return world
      return { ...leave(drop(world, "stopped")), mode: "stopped", echo: "none" }
  }
}

/** A run, and two calls that it replaced, whose replies arrive late. */
export const limit = 3

/** The rule that a step breaks, or nothing. */
export function broken(before: World, after: World): string {
  if (before.promise !== "none" && before.promise !== "pending" && before.promise !== after.promise)
    return "a promise settles once"
  if (before.view === "old" && after.view !== "old") return "an old view stays old"
  if (before.mode === "stopped" && (after.mode !== "stopped" || after.state !== before.state))
    return "a stop is final"
  const lost = ({ calls }: World) => calls.filter(({ n }) => n === "aborted").length
  if (before.calls.length === after.calls.length && lost(after) < lost(before))
    return "an abort is final"
  return ""
}
