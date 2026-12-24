import { controls, playback, player } from "../examples/overlay.js"
import { child, parallel, type ChildOf } from "../src/compose.js"
import * as f from "../src/index.js"
import { simulate } from "../src/verify.js"
import { waitFor, type OutputOf } from "../src/workflow.js"

type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
declare function same<A, B>(yes: Same<A, B>): void

// Compiled with exactOptionalPropertyTypes on and off, so no check may depend on it.
type State = f.StateOf<typeof player>
type Playback = State["data"]["playback"]
type Controls = State["data"]["controls"]
same<Playback["state"], "paused" | "playing" | "buffering">(true)
same<Extract<Playback, { state: "playing" }>["data"], { at: number }>(true)
same<Controls["state"], "pinned" | "visible" | "hidden">(true)

export const app = f.actor(player)
same<f.EventOf<typeof app>["type"], "play" | "pause" | "stall" | "ready" | "seek" | "move">(true)

// A component for one machine takes the view and the handle of its region.
export const bar: f.ViewOf<typeof playback> = app.view.children.playback
export const video: ChildOf<typeof playback> | undefined = app.children.playback
// @ts-expect-error unless a sibling adds data to an event that the component would send without it
export const overlay: f.ViewOf<typeof controls> = app.view.children.controls
export function toggle(view: f.ViewOf<typeof player>) {
  const { playback, controls } = view.children
  if (playback.is("playing")) {
    same<typeof playback.data, { at: number }>(true)
    playback.send.stall()
    // @ts-expect-error a playing video cannot become ready
    playback.send.ready()
  }
  // The controls read no position, but their send reaches the playback region, which does.
  if (controls.is("visible")) controls.send.seek(3)
  // @ts-expect-error the event carries the position that the other region needs
  if (controls.is("visible")) controls.send.seek()
  // @ts-expect-error the root event carries it too
  view.send.seek("3")
  // @ts-expect-error the delay of a region is private
  view.send["controls.hide.after"]()
  // @ts-expect-error a region has its own states only
  controls.is("playing")
  // @ts-expect-error no region of that name
  void view.children.volume
}
const step = app.view.send.play()
same<(typeof step)["status"], "accepted" | "ignored" | "queued" | "stale">(true)
if (step.status === "ignored") {
  const finished = waitFor(step, "on")
  same<Awaited<typeof finished>["status"], "ignored">(true)
}

const load = f.machine("idle", {
  idle: { start: "busy" },
  busy: { read: f.task(f.data<number>, { done: f.to("idle", () => {}), fail: "idle" }) },
})
const gate = f.machine("shut", {
  shut: { start: f.stay(() => f.refuse("shut")), open: "open" },
  open: {},
})
export const desk = f.machine("on", {
  on: parallel({ load, gate })({ leave: "off" }),
  off: { back: "on" },
})
same<f.ReasonOf<typeof desk>, "shut">(true)
same<OutputOf<typeof desk>, never>(true)

// @ts-expect-error a region needs its services
f.actor(desk)
// @ts-expect-error by the name of the region
f.actor(desk, { tasks: { read: async () => 1 } })
// @ts-expect-error with the declared result
f.actor(desk, { children: { load: { tasks: { read: async () => "1" } } } })
const read = async () => 1
export const running = f.actor(desk, { children: { load: { tasks: { read } } } })
// A sibling can refuse what this region would accept.
export function start(view: typeof running.view) {
  if (!view.is("on") || !view.children.load.is("idle")) return
  const sent = view.children.load.send.start()
  if (sent.status === "refused") {
    same<typeof sent.reason, "shut">(true)
    same<Awaited<typeof sent.tasks.read>["reason"], "shut">(true)
  }
  if (sent.status === "queued") {
    const finished = waitFor(sent, "busy")
    same<Extract<Awaited<typeof finished>, { status: "refused" }>["reason"], "shut">(true)
  }
  const done: Promise<{ status: string }> = sent.tasks.read
  return done
}

const note = f.machine("draft", { draft: { publish: "live" }, live: {} })
export const page = f.machine("on", {
  on: parallel({ gate })({
    note: child(note, { when: ({ gate }) => gate.state === "open", done: { live: "off" } }),
    reset: f.to("on", () => ({ gate: "open" as const })),
  }),
  off: {},
})
const run = simulate(desk)
run.children.load?.job("read").resolve(1)
// @ts-expect-error the simulation keeps the result type of the region
run.children.load?.job("read").resolve("1")
f.machine("off", {
  // @ts-expect-error a region starts in one of its own states
  off: { open: f.to("on", () => ({ gate: "ajar" as const })) },
  on: parallel({ gate }),
})

declare const wide: Record<string, "off">
// @ts-expect-error a row with any event can take one that a region handles
parallel({ gate })(wide)

// Data that every region can do without stays optional, and is required once one of them needs it.
const filter = f.machine("all", {
  all: { search: f.to("some", (_, query: string | undefined) => query ?? "") },
  some: f.data<string>,
})
const hint = f.machine("shown", { shown: { search: "hidden" }, hidden: {} })
const log = f.machine("empty", { empty: { search: "full" }, full: f.data<string> })
export function search(
  loose: f.ViewOf<typeof loosely, "on">,
  strict: f.ViewOf<typeof strictly, "on">,
) {
  loose.send.search()
  loose.send.search("a")
  // @ts-expect-error a query is a string
  loose.send.search(1)
  strict.send.search("a")
  // @ts-expect-error the log needs the query
  strict.send.search()
}
const loosely = f.machine("on", { on: parallel({ filter, hint }) })
const strictly = f.machine("on", { on: parallel({ filter, hint, log }) })
f.machine("on", {
  on: parallel({
    // @ts-expect-error the regions disagree on the data of search
    log,
    // @ts-expect-error and both are named
    count: f.machine("empty", { empty: { search: "full" }, full: f.data<number> }),
  }),
})
