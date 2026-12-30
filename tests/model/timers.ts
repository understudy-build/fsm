// How an actor runs three timers beside a task. timers.tla.ts checks the rules in every situation,
// and timers.test.ts takes the same steps on a real actor and a virtual clock.
//
//   idle, closed  open -> open { n: 0, at: now + 3 }
//   open          open -> open, edit: stay with the other n, touch: stay, close -> idle
//                 extend: stay with at: now + 3
//                 blink: after 2 ms with key n, stay
//                 quiet: debounce of 2 ms -> idle
//                 limit: deadline at `at` -> closed
//                 load:  task with one key, done: stay, fail -> idle

export type Event = "open" | "edit" | "touch" | "extend" | "close"
export type Name = "blink" | "quiet" | "limit"
export type Timer = { readonly name: Name; readonly left: number }
export type World = {
  readonly mode: "running" | "paused" | "stopped"
  readonly state: "idle" | "open" | "closed"
  readonly n: 0 | 1
  /** The time until `at`, which passes during a pause too. It stops at 0. */
  readonly until: number
  /** The timers on the clock, in the order in which they started. */
  readonly clock: readonly Timer[]
  /** `blink` fired for this key. The other two leave the state when they fire. */
  readonly blinked: boolean
  readonly load: "none" | "started" | "done"
  /** An aborted call has yet to reply. */
  readonly late: boolean
  /** What a subscriber sends when it hears of the next commit. */
  readonly echo: "none" | Event
}
export type Action =
  | { readonly type: "send"; readonly event: Event }
  /** Zero lets the clock run what is overdue. */
  | { readonly type: "advance"; readonly ms: 0 | 1 }
  | { readonly type: "reply"; readonly ok: boolean }
  | { readonly type: "echo"; readonly event: Event }
  | { readonly type: "late" | "pause" | "resume" | "stop" }
/** A commit, and who caused it. */
export type Entry = {
  readonly by: "caller" | "subscriber" | "service" | "clock"
  readonly state: World["state"]
  readonly n: 0 | 1
}
export type Step = {
  readonly world: World
  /** The commits that a subscriber heard of, in order. */
  readonly log: readonly Entry[]
}

export const first: World = {
  mode: "running",
  state: "idle",
  n: 0,
  until: 0,
  clock: [],
  blinked: false,
  load: "none",
  late: false,
  echo: "none",
}

const without = (clock: readonly Timer[], name: Name) =>
  clock.filter((timer) => timer.name !== name)

/** Cancel all work of the visit. */
const drop = (world: World): World => ({
  ...world,
  clock: [],
  blinked: false,
  load: "none",
  late: world.late || world.load === "started",
})
const leave = (world: World, state: "idle" | "closed"): World => ({
  ...drop(world),
  state,
  n: 0,
  until: 0,
})

export function answer({ mode, state }: World, event: Event): "accepted" | "ignored" | "stale" {
  if (mode === "stopped") return "stale"
  return state === "open" || event === "open" ? "accepted" : "ignored"
}

/** Commit one event. No timer starts yet. */
function commit(world: World, event: Event): World {
  if (answer(world, event) !== "accepted") return world
  if (event === "open") return { ...drop(world), state: "open", n: 0, until: 3 }
  if (event === "close") return leave(world, "idle")
  // Every accepted public event ends the quiet.
  const loud: World = { ...world, clock: without(world.clock, "quiet") }
  if (event === "edit")
    return {
      ...loud,
      n: world.n === 0 ? 1 : 0,
      clock: without(loud.clock, "blink"),
      blinked: false,
    }
  // The same timestamp is the same deadline.
  if (event === "extend" && world.until !== 3)
    return { ...loud, until: 3, clock: without(loud.clock, "limit") }
  return loud
}

function arm(world: World, name: Name, left: number): World {
  return world.clock.some((timer) => timer.name === name)
    ? world
    : { ...world, clock: [...world.clock, { name, left }] }
}
/** The queue is empty: start what the state still asks for, in the order of the machine. */
function begin(world: World): World {
  if (world.mode !== "running" || world.state !== "open") return world
  const blink = world.blinked ? world : arm(world, "blink", 2)
  const all = arm(arm(blink, "quiet", 2), "limit", blink.until)
  return all.load === "none" ? { ...all, load: "started" } : all
}

/** A commit reaches the subscriber, whose send runs before any work starts. */
function publish(world: World, by: Entry["by"], log: readonly Entry[]): Step {
  if (world.mode !== "running") return { world, log }
  const heard: Entry[] = [...log, { by, state: world.state, n: world.n }]
  const event = world.echo
  if (event === "none") return { world: begin(world), log: heard }
  const spent: World = { ...world, echo: "none" }
  if (answer(spent, event) !== "accepted") return { world: begin(spent), log: heard }
  const next = commit(spent, event)
  return {
    world: begin(next),
    log: [...heard, { by: "subscriber", state: next.state, n: next.n }],
  }
}

/** Run the timer that is due. Of two, the one that started first. */
function fire(at: Step): Step {
  const { world, log } = at
  const due = world.clock.find(({ left }) => left === 0)
  if (!due) return at
  const spent: World = { ...world, clock: without(world.clock, due.name) }
  if (due.name === "blink") return publish({ ...spent, blinked: true }, "clock", log)
  return publish(leave(spent, due.name === "quiet" ? "idle" : "closed"), "clock", log)
}
/** No timer starts with a delay of zero here, so three rounds run all that is due. */
const ring = (at: Step) => fire(fire(fire(at)))
function advance(world: World, ms: 0 | 1): Step {
  const rung = ring({ world, log: [] })
  if (ms === 0) return rung
  const { until, clock } = rung.world
  return ring({
    world: {
      ...rung.world,
      until: until > 0 ? until - 1 : 0,
      clock: clock.map(({ name, left }) => ({ name, left: left - 1 })),
    },
    log: rung.log,
  })
}

/** Whether the action has a meaning in this situation. */
export function allowed(world: World, action: Action): boolean {
  switch (action.type) {
    case "send":
      return true
    case "advance":
      return world.mode !== "stopped"
    case "reply":
      return world.load === "started"
    case "late":
      return world.late
    case "echo":
      return world.mode === "running" && world.echo === "none"
    case "pause":
      return world.mode === "running"
    case "resume":
      return world.mode === "paused"
    case "stop":
      return world.mode !== "stopped"
  }
}

export function step(world: World, action: Action): Step {
  if (!allowed(world, action)) return { world, log: [] }
  switch (action.type) {
    case "send":
      if (answer(world, action.event) !== "accepted") return { world, log: [] }
      return publish(commit(world, action.event), "caller", [])
    case "advance":
      return advance(world, action.ms)
    case "reply":
      return publish(
        action.ok ? { ...world, load: "done" } : leave({ ...world, load: "done" }, "idle"),
        "service",
        [],
      )
    case "late":
      return { world: { ...world, late: false }, log: [] }
    case "echo":
      return { world: { ...world, echo: action.event }, log: [] }
    case "pause":
      // What fired or replied stays so. The rest starts again with the next subscriber.
      return {
        world: {
          ...drop(world),
          mode: "paused",
          blinked: world.blinked,
          load: world.load === "done" ? "done" : "none",
          // The subscriber that would send it has left.
          echo: "none",
        },
        log: [],
      }
    case "resume":
      return { world: begin({ ...world, mode: "running" }), log: [] }
    case "stop":
      return { world: { ...drop(world), mode: "stopped", until: 0, echo: "none" }, log: [] }
  }
}

const events: readonly Event[] = ["open", "edit", "touch", "extend", "close"]
export const actions: readonly Action[] = [
  ...events.flatMap((event): Action[] => [
    { type: "send", event },
    { type: "echo", event },
  ]),
  { type: "advance", ms: 0 },
  { type: "advance", ms: 1 },
  { type: "reply", ok: true },
  { type: "reply", ok: false },
  { type: "late" },
  { type: "pause" },
  { type: "resume" },
  { type: "stop" },
]
