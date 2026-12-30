// How an actor starts two tasks when a service sends, throws, pauses or stops before it returns its
// promise. starting.tla.ts checks the rules in every situation, and starting.test.ts takes the same
// steps on a real actor. scheduler.ts covers old views, subscribers that send and replies that cross
// a send, so replies arrive at once here.
//
//   idle  start -> busy { n: 0 }
//   busy  start -> busy, edit: stay with the other n, touch: stay, cancel -> idle
//         first:  task with one key, done: stay, fail -> idle
//         second: task with key n,   done: stay, fail -> idle

export type Event = "start" | "edit" | "touch" | "cancel"
export type Name = "first" | "second"
/** What a service does before it returns. */
export type Deed = Event | "throw" | "pause" | "stop"
export type Run = "none" | "reserved" | "started" | "done"
export type Outcome = "done" | "failed" | "cancelled" | "stopped"
export type Call = {
  readonly name: Name
  /** What it received, until its actor gives up on it. */
  readonly n: 0 | 1 | "aborted"
}
export type World = {
  readonly mode: "running" | "paused" | "stopped"
  readonly state: "idle" | "busy"
  readonly n: 0 | 1
  readonly first: Run
  readonly second: Run
  /** The live calls and the last aborted one, in the order in which they started. */
  readonly calls: readonly Call[]
  /** Whether somebody waits for `second`, since any one of the sends. */
  readonly promise: "none" | "pending" | Outcome
  /** The service that does something on its next call. */
  readonly by: "nobody" | Name
  readonly does: "nothing" | Deed
}
export type Action =
  | { readonly type: "send"; readonly event: Event; readonly follow: boolean }
  | { readonly type: "reply"; readonly call: number; readonly ok: boolean }
  | { readonly type: "plan"; readonly by: Name; readonly does: Deed }
  | { readonly type: "pause" | "resume" | "stop" }
/** A service that received n, or a commit that subscribers heard of. */
export type Entry = {
  readonly who: Name | "actor"
  readonly state: "idle" | "busy"
  readonly n: 0 | 1
}
export type Step = {
  readonly world: World
  /** What happened, in order. */
  readonly log: readonly Entry[]
  /** What the promise said, if it settled. The world then forgets it. */
  readonly outcome: "none" | Outcome
}
type Draft = Pick<Step, "world" | "log">

export const first: World = {
  mode: "running",
  state: "idle",
  n: 0,
  first: "none",
  second: "none",
  calls: [],
  promise: "none",
  by: "nobody",
  does: "nothing",
}

const settle = (world: World, promise: Outcome): World =>
  world.promise === "pending" ? { ...world, promise } : world

/** End one run. Its call hears about it, and whoever waits for it gets the reason. */
function drop(world: World, name: Name, outcome: "cancelled" | "stopped"): World {
  const run = world[name]
  const calls =
    run === "started"
      ? world.calls.map((call) => (call.name === name ? { ...call, n: "aborted" as const } : call))
      : world.calls
  const next: World =
    name === "second" && (run === "reserved" || run === "started") ? settle(world, outcome) : world
  return name === "first" ? { ...next, calls, first: "none" } : { ...next, calls, second: "none" }
}
const dropBoth = (world: World, outcome: "cancelled" | "stopped") =>
  drop(drop(world, "first", outcome), "second", outcome)

/** Choose the next work. It starts once the queue is empty and somebody subscribes. */
const reserve = (world: World): World =>
  world.state === "idle"
    ? world
    : {
        ...world,
        first: world.first === "none" ? "reserved" : world.first,
        second: world.second === "none" ? "reserved" : world.second,
      }
/** Commit one event of a busy state, or the start of an idle one. Nothing starts yet. */
function commit(world: World, event: Event | "throw"): World {
  if (event === "cancel" || event === "throw")
    return { ...dropBoth(world, "cancelled"), state: "idle", n: 0 }
  if (event === "start") return reserve({ ...dropBoth(world, "cancelled"), state: "busy", n: 0 })
  if (event === "edit")
    return reserve({ ...drop(world, "second", "cancelled"), n: world.n === 0 ? 1 : 0 })
  return reserve(world)
}
/** A paused actor has no subscriber. */
const heard = ({ world, log }: Draft): Draft => ({
  world,
  log: world.mode === "running" ? [...log, { who: "actor", state: world.state, n: world.n }] : log,
})

function pause(world: World): World {
  const one = world.first === "done" ? world : drop(world, "first", "cancelled")
  const both = one.second === "done" ? one : drop(one, "second", "cancelled")
  return { ...both, mode: "paused" }
}
const stop = (world: World): World => ({
  ...dropBoth(world, "stopped"),
  mode: "stopped",
  by: "nobody",
  does: "nothing",
})

type Start = Draft & {
  /** What the service sent. It waits for its turn, and no other service starts before it. */
  readonly mail: "none" | Event | "throw"
}
function launch(start: Start, name: Name): Start {
  const { world, log, mail } = start
  if (world.mode !== "running" || mail !== "none" || world[name] !== "reserved") return start
  const { n, does } = world
  const calls = [...world.calls, { name, n }]
  const next: World =
    name === "first"
      ? { ...world, calls, first: "started" }
      : { ...world, calls, second: "started" }
  const called: Entry[] = [...log, { who: name, state: "busy", n }]
  if (world.by !== name || does === "nothing") return { world: next, log: called, mail: "none" }
  const spent: World = { ...next, by: "nobody", does: "nothing" }
  if (does === "pause") return { world: pause(spent), log: called, mail: "none" }
  if (does === "stop") return { world: stop(spent), log: called, mail: "none" }
  if (does !== "throw") return { world: spent, log: called, mail: does }
  // A service that throws has replied, so nobody waits for it and no call is left to abort.
  const answered = { ...spent, calls: world.calls }
  return {
    world:
      name === "first"
        ? { ...answered, first: "done" }
        : { ...settle(answered, "failed"), second: "done" },
    log: called,
    mail: "throw",
  }
}
const both = (start: Start) => launch(launch(start, "first"), "second")
/** Start what the state still asks for. A service sends once, so the second round is the last. */
function begin({ world, log }: Draft): Draft {
  const { mail, ...once } = both({ world, log, mail: "none" })
  if (mail === "none") return once
  const twice = both({ ...heard({ world: commit(once.world, mail), log: once.log }), mail: "none" })
  return { world: twice.world, log: twice.log }
}
/** Older aborted calls can only repeat the last one, and a promise that settled has no more to say. */
function end({ world, log }: Draft): Step {
  const { calls, promise } = world
  const kept = calls.filter(
    ({ n }, index) =>
      n !== "aborted" || !calls.some((later, at) => at > index && later.n === "aborted"),
  )
  const settled = promise !== "none" && promise !== "pending"
  return {
    world: { ...world, calls: kept, promise: settled ? "none" : promise },
    log,
    outcome: settled ? promise : "none",
  }
}

export function answer(world: World, event: Event): "accepted" | "ignored" | "stale" {
  if (world.mode === "stopped") return "stale"
  return world.state === "busy" || event === "start" ? "accepted" : "ignored"
}

/** Whether the action has a meaning in this situation. */
export function allowed(world: World, action: Action): boolean {
  const { mode } = world
  switch (action.type) {
    case "send":
      return true
    case "reply":
      return action.call < world.calls.length
    case "plan":
      return mode !== "stopped" && world.by === "nobody"
    case "pause":
      return mode === "running"
    case "resume":
      // Nobody can unsubscribe before their subscribe has returned.
      return mode === "paused" && world.does !== "pause"
    case "stop":
      return mode !== "stopped"
  }
}

function send(world: World, event: Event, follow: boolean): Draft {
  if (answer(world, event) !== "accepted") return { world, log: [] }
  const next = commit(world, event)
  const followed: World =
    follow && next.promise === "none" && next.state === "busy"
      ? { ...next, promise: next.second === "done" ? "done" : "pending" }
      : next
  return begin(heard({ world: followed, log: [] }))
}
function reply(world: World, index: number, ok: boolean): Draft {
  const { name, n } = world.calls[index]!
  const next: World = { ...world, calls: world.calls.filter((_, at) => at !== index) }
  if (n === "aborted") return { world: next, log: [] }
  const settled = name === "second" ? settle(next, ok ? "done" : "failed") : next
  const done: World =
    name === "first" ? { ...settled, first: "done" } : { ...settled, second: "done" }
  return begin(heard({ world: ok ? done : commit(done, "throw"), log: [] }))
}

function act(world: World, action: Action): Draft {
  switch (action.type) {
    case "send":
      return send(world, action.event, action.follow)
    case "reply":
      return reply(world, action.call, action.ok)
    case "plan":
      return { world: { ...world, by: action.by, does: action.does }, log: [] }
    case "pause":
      return { world: pause(world), log: [] }
    case "resume":
      return begin({ world: reserve({ ...world, mode: "running" }), log: [] })
    case "stop":
      return { world: stop(world), log: [] }
  }
}
export const step = (world: World, action: Action): Step =>
  end(allowed(world, action) ? act(world, action) : { world, log: [] })

const events: readonly Event[] = ["start", "edit", "touch", "cancel"]
const deeds: readonly Deed[] = [...events, "throw", "pause", "stop"]
export const actions: readonly Action[] = [
  ...events.flatMap((event): Action[] => [
    { type: "send", event, follow: false },
    { type: "send", event, follow: true },
  ]),
  // Two live calls and an aborted one.
  ...[0, 1, 2].flatMap((call): Action[] => [
    { type: "reply", call, ok: true },
    { type: "reply", call, ok: false },
  ]),
  ...deeds.flatMap((does): Action[] => [
    { type: "plan", by: "first", does },
    { type: "plan", by: "second", does },
  ]),
  { type: "pause" },
  { type: "resume" },
  { type: "stop" },
]
