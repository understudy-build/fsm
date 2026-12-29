import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"

import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest"

import { batch, resource, watch } from "../src/activities.js"
import { child, group, join, parallel } from "../src/compose.js"
import * as f from "../src/index.js"
import { explain, record } from "../src/inspect.js"
import { reproduce, simulate, virtualClock } from "../src/verify.js"
import { when } from "../src/workflow.js"

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

type Order = { city: string; note?: string }
const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.on(f.data<Order>, {
    search: f.to("loading"),
    cancel: "idle",
    note: f.stay((data, note: string) => ({ ...data, note })),
    lookup: f.task({
      input: "city",
      done: "ready",
      fail: f.to("failed", ({ city }) => ({ city })),
    }),
    slow: f.after(
      5000,
      f.to("failed", ({ city }) => ({ city })),
    ),
  }),
  ready: f.on(f.data<{ place: string }>, {
    search: "loading",
    save: [
      f.to("saved", ({ place }) => (place ? undefined : f.skip)),
      f.stay(() => f.refuse("Nothing to save")),
    ],
    rename: f.stay((_, name: { value: string }) => ({ place: name.value })),
  }),
  failed: f.on(f.data<Order>, { search: "loading", retry: f.to("loading", (data) => data) }),
  saved: {},
})

function open() {
  const replies: Record<string, (place: string) => void> = {}
  const errors: unknown[] = []
  const app = f.actor(search, {
    onError: (cause) => void errors.push(cause),
    tasks: {
      lookup: (city) => new Promise((resolve) => (replies[city] = (place) => resolve({ place }))),
    },
  })
  /** The answer to a question about this actor, without the place that created it. */
  const why = (...args: [event?: string, data?: unknown]) =>
    (args.length ? explain(app, ...(args as [string])) : explain(app)).replace(
      /\nCreated at .*/,
      "",
    )
  return { app, replies, errors, why }
}

test("tells where an actor is, how it got there, what it waits for and what it takes", async () => {
  const { app, replies, why } = open()
  app.view.send.search?.({ city: "Paris" })
  await vi.advanceTimersByTimeAsync(200)
  app.view.send.search?.({ city: "Lyon" })
  await vi.advanceTimersByTimeAsync(100)
  replies.Paris!("Eiffel Tower")
  for (const note of ["c", "ch", "cheap"]) app.view.send.note?.(note)
  await vi.advanceTimersByTimeAsync(20)
  expect(why()).toMatchInlineSnapshot(`
    "loading { city: "Lyon", note: "cheap" } for 120 ms

    History
      320 ms ago  ·                                     starts in idle
      320 ms ago  search { city: "Paris" }              idle → loading, starts slow, lookup
      120 ms ago  search { city: "Lyon" }               enters loading again, restarts slow, lookup
      20 ms ago   note "cheap" ×3                       stays in loading: note undefined → "cheap"
      20 ms ago   lookup.done { place: "Eiffel Tower" }  dropped: "search" had stopped lookup 100 ms earlier

    Waiting for
      slow    timer of 5 s, due in 4.9 s: after → failed
      lookup  task running for 120 ms: done → ready, fail → failed

    Takes
      search  → loading
      cancel  → idle
      note    → stays"
  `)
})

test("a late click explains which event ended the view it came from", async () => {
  const { app } = open()
  app.view.send.search?.({ city: "Paris" })
  const paris = app.view
  await vi.advanceTimersByTimeAsync(300)
  app.view.send.search?.({ city: "Lyon" })
  await vi.advanceTimersByTimeAsync(40)
  if (paris.state !== "loading") throw new Error("Expected a search")
  const step = paris.send.cancel()
  await vi.advanceTimersByTimeAsync(10)
  expect(explain(step)).toMatchInlineSnapshot(`
    "cancel, 10 ms ago
    Dropped: it was sent from an earlier loading, which "search" had ended 40 ms before.
    The actor was in loading { city: "Lyon" } when it arrived.
    Read the view again before you send: loading takes search, cancel, note.

    Now loading { city: "Lyon" } for 50 ms"
  `)
  expect(explain(paris)).toMatch(
    'This view is out of date: "search" left loading 50 ms ago, so its methods do nothing now.',
  )
})

test("an event that the state does not take names the states that do, and the way there", () => {
  const { app, why } = open()
  app.view.send.search?.({ city: "Paris" })
  expect(why("save")).toMatchInlineSnapshot(`
    "loading { city: "Paris" } for 0 ms

    "save" would be ignored: loading does not take it.
    ready takes it.
    Shortest way there: lookup.done → ready."
  `)
  expect(why("serach")).toMatch('no state takes it. Did you mean "search"?')
  expect(why("teleport")).toMatch(/no state takes it\.$/)
})

test("an ordered choice shows which branch decides", async () => {
  const { app, replies, why } = open()
  app.view.send.search?.({ city: "Paris" })
  replies.Paris!("")
  await vi.advanceTimersByTimeAsync(0)
  expect(why("save")).toMatchInlineSnapshot(`
    "ready { place: "" } for 0 ms

    "save" would be refused: "Nothing to save".
    Branches of "save" in ready:
      1. to saved  skipped: its mapper returned f.skip
      2. stay      chosen: its mapper refuses"
  `)
  expect(app.get().state).toBe("ready")
})

test("an event that would throw says what is missing", async () => {
  const { app, replies, why } = open()
  app.view.send.search?.({ city: "Paris" })
  replies.Paris!("Louvre")
  await vi.advanceTimersByTimeAsync(0)
  expect(why("rename")).toMatch(
    'No data was passed. If the event carries some, add it: explain(app, "rename", data).',
  )
  expect(why("rename", { value: "Orsay" })).toMatch(
    '"rename" { value: "Orsay" } would be accepted: stays in ready: place "Louvre" → "Orsay".',
  )
})

test("an accepted send tells what followed", async () => {
  const { app } = open()
  const step = app.view.send.search!({ city: "Paris" })
  await vi.advanceTimersByTimeAsync(5000)
  expect(explain(step)).toMatchInlineSnapshot(`
    "search { city: "Paris" }, 5 s ago
    Accepted: idle → loading, starts slow, lookup.

    Since then
      just now  slow.after  loading → failed { city: "Paris" }, stops lookup

    Now failed { city: "Paris" } for 0 ms"
  `)
})

test("work that does not run gives its reason", () => {
  const model = f.machine(
    { state: "open", data: { live: false, count: 0 } },
    {
      open: f.on(f.data<{ live: boolean; count: number }>, {
        go: f.stay((data) => ({ ...data, live: true })),
        prices: watch<number>()({
          key: ({ live }) => live,
          when: ({ live }) => live,
          each: f.stay((data, count: number) => ({ ...data, count })),
        }),
        full: when(({ count }) => count > 9, "closed"),
      }),
      closed: {},
    },
  )
  const page = simulate(model)
  expect(explain(page)).toMatchInlineSnapshot(`
    "open { live: false, count: 0 } for 0 ms

    History
      just now  ·  starts in open { live: false, count: 0 }

    Not running
      prices     watch: its when is false: ({ live }) => live
      full.when  automatic rule: its test is false: ({ count }) => count > 9

    Takes
      go  → stays"
  `)
  expect(explain(page, "go")).toMatch("live false → true, starts prices.")
  page.send("go")
  page.watch("prices").push(12)
  expect(explain(page)).toMatch("open → closed (full.when), stops prices")
})

test("an acquired resource has replied, although its owner still holds it", async () => {
  const rooms = f.machine(
    { state: "open", data: { room: "A" } },
    {
      open: f.on(f.data<{ room: string; receipt?: string }>, {
        close: "idle",
        reserve: resource<string>()({
          input: "room",
          done: f.stay(({ room }, receipt) => ({ room, receipt })),
          fail: "idle",
        }),
      }),
      idle: {},
    },
  )
  const app = f.actor(rooms, {
    tasks: { reserve: async () => "r1", "reserve.release": async () => {} },
  })
  expect(explain(app)).toMatch(/Waiting for\n  reserve  task running/)
  await vi.advanceTimersByTimeAsync(0)
  expect(explain(app)).not.toContain("Waiting for")
  expect(explain(app)).toMatch(/Not running\n  reserve  task: it replied since open was entered/)
})

test("regions and children answer for themselves and in the history of their parent", () => {
  const player = f.machine("playing", { playing: { pause: "paused" }, paused: { play: "playing" } })
  const controls = f.machine("shown", {
    shown: { move: f.to("shown"), hide: f.after(3000, "hidden") },
    hidden: { move: "shown" },
  })
  const comment = f.machine("writing", {
    writing: { post: "posted", discard: "gone" },
    posted: {},
    gone: {},
  })
  const video = f.machine("closed", {
    closed: { open: "opened" },
    opened: parallel({ player, controls })({
      close: "closed",
      comment: child(comment, { done: { posted: f.stay() as never, gone: "closed" } }),
    }),
  })
  const page = simulate(video)
  expect(explain(page, "play")).toContain("opened takes it")
  page.send("open")
  page.advance(1000)
  page.send("move")
  page.send("pause")
  expect(explain(page)).toMatchInlineSnapshot(`
    "opened (player: paused, controls: shown) for 1 s

    History
      1 s ago   ·           starts in closed
      1 s ago   open        closed → opened (player: playing, controls: shown), starts comment, controls.hide
      1 s ago   comment: ·  starts in writing
      just now  move        stays in opened: controls shown again, restarts controls.hide
      just now  pause       stays in opened: player playing → paused

    Waiting for
      comment        child, in writing
      controls.hide  timer of 3 s, due in 3 s: after → hidden

    Takes
      close  → closed
      play   → player: playing
      move   → controls: shown"
  `)
  expect(explain(page, "pause")).toMatchInlineSnapshot(`
    "opened (player: paused, controls: shown) for 1 s

    "pause" would be ignored: opened (player: paused, controls: shown) does not take it.
    In player, playing takes it.
    Shortest way there: play → playing."
  `)
  expect(explain(page.children.controls!, "move")).toMatch(
    "controls shown again, restarts controls.hide",
  )
  expect(explain(page.children.comment!)).toMatch(/^comment: writing for 1 s/)
  page.children.comment!.send("discard")
  expect(explain(page)).toMatch(/comment: discard +writing → gone/)
})

test("the parent records child starts and stops, and a child its own pauses", () => {
  const page = f.machine("open", {
    open: { edit: f.stay(), note: child(f.machine("on", { on: { fade: f.after(5, "on") } })) },
  })
  const sim = simulate(page)
  sim.pause()
  sim.send("edit")
  sim.resume()
  sim.stop()
  const answer = explain(sim)
  expect(answer).toContain("starts in open, starts note")
  expect(answer).toMatch(/note: · +pauses with its parent, stops fade$/m)
  expect(answer).toMatch(/edit +stays in open$/m)
  expect(answer).toMatch(/note: · +resumes with its parent, starts fade$/m)
  expect(answer).toContain("stops in open, stops note")
})

test("a reply that comes after its work ended says what ended it", async () => {
  const { app, replies, why } = open()
  app.view.send.search?.({ city: "Paris" })
  await vi.advanceTimersByTimeAsync(10)
  app.view.send.search?.({ city: "Lyon" })
  await vi.advanceTimersByTimeAsync(90)
  replies.Paris!("Louvre")
  await vi.advanceTimersByTimeAsync(0)
  expect(why()).toMatch(
    'lookup.done { place: "Louvre" }  dropped: "search" had stopped lookup 90 ms earlier',
  )
})

test("lists every actor with the line that created it", () => {
  const { app } = open()
  expect(explain()).toMatch(/idle for 0 ms +created at .*inspect\.test\.ts:\d+:\d+/)
  app.stop()
  expect(explain(app)).toMatch(
    /^idle, stopped just now\nIt drops every event, because it stopped\./,
  )
  expect(explain(app, "search")).toMatch('"search" would be dropped, because the actor stopped.')
})

test("a group keeps its work, and the answer says so", () => {
  const model = f.machine("write", {
    open: group(
      { write: { look: "read" }, read: { edit: "write" } },
      { save: f.task({ done: "closed", fail: "closed" }), close: "closed" },
    ),
    closed: {},
  })
  const page = simulate(model)
  expect(explain(page, "look")).toMatch('"look" would be accepted: write → read.')
  expect(explain(page, "close")).toMatch('"close" would be accepted: write → closed, stops save.')
})

test("hostile values are cut short and never run code", () => {
  const model = f.machine("empty", {
    empty: { set: "full" },
    full: f.on(f.data<unknown>, { set: f.stay() }),
  })
  const app = f.actor(model)
  const set = (data: unknown) => app.attempt("set", data)
  const loop: Record<string, unknown> = { id: 1 }
  loop.self = loop
  const { proxy, revoke } = Proxy.revocable({}, {})
  let reads = 0
  const trap = {
    get secret() {
      return ++reads
    },
  }
  for (const [value, text] of [
    [loop, "{ id: 1, self: (circular) }"],
    [trap, "{ secret: (getter) }"],
    [proxy, "(unreadable)"],
    ["x".repeat(5_000_000), '…"'],
    [Array.from({ length: 1e6 }, (_, i) => i), " more]"],
    [new Map([["a", 1n]]), 'Map(1) { "a" => 1n }'],
    ["line\nbreak", '"line\\nbreak"'],
    [new Uint8Array(9), "Uint8Array(9 bytes)"],
  ] as const) {
    set(value)
    if (value === proxy) revoke()
    const answer = explain(app)
    expect(answer).toContain(text)
    expect(answer.length).toBeLessThan(4000)
  }
  expect(reads).toBe(0)
})

test("wrong arguments get an answer, not a crash", () => {
  expect(explain(undefined as never)).toMatch(
    "explain needs a machine, an actor, a view or the result of a send, and got undefined.",
  )
  expect(explain({})).toMatch(
    "explain needs a machine, an actor, a child, a view, its send, or the result of a send.",
  )
  expect(explain(open().app, 5 as never)).toBe(
    "The event is its name or { type, data }, and got 5.",
  )
  expect(explain(open().app.attempt("search", { city: "Oslo" }))).toMatch("The result of attempt")
  expect(() => record({})).toThrow("Pass record an actor")
  expect(() => record(open().app, { limit: 0 })).toThrow("Invalid limit: 0")
  for (const wrong of [
    null,
    { steps: 3 },
    { version: 1, start: { state: "idle" }, steps: [{ at: 0, status: "accepted" }] },
  ])
    expect(() => reproduce(search, wrong as never)).toThrow("Expected a recording")
})

test("production keeps no history until record starts one", async () => {
  vi.stubEnv("NODE_ENV", "production")
  const { app, replies, why } = open()
  const first = app.view.send.search!({ city: "Paris" })
  expect(why()).toBe(
    'loading { city: "Paris" }.\nTakes: search, cancel, note.\nProduction builds keep no history: call record(app) to start one.',
  )
  expect(why("save")).toMatch('"save" would be ignored, refused or dropped now.')
  expect(explain(first)).toMatch("call record(app) before it.")
  const tape = record(app)
  replies.Paris!("Louvre")
  await vi.advanceTimersByTimeAsync(0)
  expect(why()).toMatch('lookup.done { place: "Louvre" }  loading → ready')
  tape.stop()
  app.view.send.search?.({ city: "Lyon" })
  expect(tape.steps.map(({ event, state }) => [event?.type, state])).toEqual([
    ["lookup.done", "ready"],
  ])
  expect(reproduce(search, tape)).toMatchObject({ status: "same" })
})

test("a long session keeps its recent past, from a point that can run again", () => {
  const clock = virtualClock()
  const model = f.machine(
    { state: "on", data: 0 },
    { on: f.on(f.data<number>, { add: f.stay((n) => n + 1) }) },
  )
  const app = f.actor(model, { clock })
  const tape = record(app, { limit: 100 })
  return (async () => {
    for (let i = 0; i < 1050; i++) {
      app.view.send.add()
      if (i % 10 === 0) await Promise.resolve()
    }
    expect(tape.steps.length).toBeGreaterThanOrEqual(100)
    expect(tape.steps.length).toBeLessThan(400)
    expect(tape.dropped + tape.steps.length).toBeGreaterThanOrEqual(1050)
    const again = reproduce(model, tape)
    expect(again.status).toBe("same")
    expect(again.sim.get().data).toBe(1050)
    expect(explain(app)).toMatch(/History, last \d+, after \d+ steps that it forgot/)
  })()
})

test("a fixed machine names the first step that changed", async () => {
  const { app, replies } = open()
  app.view.send.search?.({ city: "Paris" })
  replies.Paris!("")
  await vi.advanceTimersByTimeAsync(0)
  if (app.view.state === "ready") app.view.send.save()
  const report = JSON.stringify(record(app))
  const fixed = f.machine("idle", {
    idle: f.on(f.discard, { search: "loading" }),
    loading: f.on(f.data<Order>, {
      search: f.to("loading"),
      lookup: f.task(f.data<{ place: string }>, {
        input: "city",
        done: [f.to("ready", (_, found) => (found.place ? found : f.skip)), "idle"],
        fail: "idle",
      }),
    }),
    ready: f.on(f.data<{ place: string }>, { search: "loading" }),
  })
  const result = reproduce(fixed, JSON.parse(report))
  expect(result).toMatchObject({
    status: "different",
    step: 1,
    why: '"lookup.done" led to ready then, and leads to idle now',
  })
  expect(explain(result.sim)).toMatch('lookup.done { place: "" }  loading → idle')
})

test("a loop of events reads as one line, with the limit that stopped it", () => {
  const model = f.machine("on", { on: { again: f.to("on") } })
  const errors: unknown[] = []
  const app = f.actor(model, { maxSteps: 50, onError: (cause) => errors.push(cause) })
  app.subscribe(() => app.view.send.again())
  expect(() => app.view.send.again()).toThrow("Actor exceeded 50 synchronous steps")
  const answer = explain(app)
  expect(answer).toMatch(/^on for/)
  expect(answer).toMatch(/again ×50 +enters on again/)
  expect(answer).toMatch("reports FeedbackLoop: Actor exceeded 50 synchronous steps")
})

test("thousands of children take one line of history", () => {
  const model = f.machine(
    { state: "all", data: Array.from({ length: 3000 }, (_, i) => i) },
    {
      all: f.on(f.data<readonly number[]>, {
        rows: child(f.machine("on", { on: {} })).each((ids: readonly number[]) => ids, {}),
      }),
    },
  )
  const answer = explain(simulate(model))
  expect(answer).toContain("starts rows ×3000")
  expect(answer).toMatch(/rows ×3000 +starts in on/)
  expect(answer.length).toBeLessThan(2000)
})

test("answers from inside a listener and for a send that was queued there", () => {
  const model = f.machine("a", { a: { go: "b" }, b: { back: "a" } })
  const app = f.actor(model)
  const answers: string[] = []
  let queued: object | undefined
  app.subscribe(({ state }) => {
    if (state !== "b" || app.view.state !== "b") return
    queued = app.view.send.back()
    answers.push(explain(app))
  })
  app.attempt("go")
  expect(answers).toEqual([expect.stringMatching(/^b for 0 ms/)])
  expect(explain(queued!)).toMatch("Accepted: b → a.")
})

test("finds the actor in the ref, store or accessor of a framework", () => {
  const { app } = open()
  for (const held of [{ value: app.view }, { current: app.view }, () => app.view])
    expect(explain(held)).toMatch(/^idle for 0 ms/)
})

/** What an event would start and stop, and what it did. Both come from the scheduler. */
function foretold(
  app: Parameters<typeof explain>[0] & { attempt: unknown },
  ...event: [string, unknown?]
) {
  const work = (line: string | undefined) =>
    line?.match(/(, (starts|stops|restarts) .*?)\.?$/)?.[1] ?? ""
  const asked = work(explain(app, ...(event as [string])).split("\n")[2])
  ;(app.attempt as (type: string, data?: unknown) => unknown)(...event)
  const [type] = event
  const did = explain(app)
    .split("\n")
    .filter((line) => /^ +(just now|.* ago) /.test(line) && line.includes("  " + type))
  return { asked, did: work(did.at(-1)) }
}

test("explain foretells that a finished child of a list stays finished", () => {
  const upload = f.machine("sending", { sending: { finish: "sent" }, sent: {} })
  type Files = { ids: readonly string[]; sent: number }
  const start: Files = { ids: ["a", "b"], sent: 0 }
  const model = f.machine(
    { state: "on", data: start },
    {
      on: f.on(f.data<Files>, {
        add: f.stay(({ ids, sent }, id: string) => ({ ids: [...ids, id], sent })),
        drop: f.stay(({ ids, sent }, id: string) => ({
          ids: ids.filter((one) => one !== id),
          sent,
        })),
        uploads: child(upload).each("ids", {
          done: { sent: f.stay(({ ids, sent }) => ({ ids, sent: sent + 1 })) },
        }),
      }),
    },
  )
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  app.children.uploads!.get("a")!.attempt("finish")
  const added = ", starts uploads[c]"
  expect(foretold(app, "add", "c")).toEqual({ asked: added, did: added })
  expect(foretold(app, "drop", "a")).toEqual({ asked: "", did: "" })
  const again = ", starts uploads[a]"
  expect(foretold(app, "add", "a")).toEqual({ asked: again, did: again })
  const dropped = ", stops uploads[b]"
  expect(foretold(app, "drop", "b")).toEqual({ asked: dropped, did: dropped })
})

test("explain foretells that a key made anew on each step restarts its task", () => {
  type Search = { query: string; page: number; note: string }
  const start: Search = { query: "a", page: 1, note: "" }
  const model = f.machine(
    { state: "on", data: start },
    {
      on: f.on(f.data<Search>, {
        jot: f.stay((data, note: string) => ({ ...data, note })),
        load: f.run(() => new Promise<never>(() => {}), {
          key: ({ query, page }) => [query, page],
          done: "off",
          fail: "off",
        }),
      }),
      off: {},
    },
  )
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  expect(foretold(app, "jot", "hi")).toEqual({ asked: ", restarts load", did: ", restarts load" })
})

test("a step that leaves a join does not claim to stop the child that finished before it", () => {
  const half = f.machine("open", { open: { finish: "closed" }, closed: {} })
  const model = f.machine("both", {
    both: {
      halves: join({ left: [half, "closed"], right: [half, "closed"] }, "after"),
      leave: "after",
    },
    after: {},
  })
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  app.children.left!.attempt("finish")
  expect(foretold(app, "leave")).toEqual({ asked: ", stops right", did: ", stops right" })
})

test("explain foretells the work of a region inside a region", () => {
  const inner = f.machine("on", { on: { fade: f.after(50, "off") }, off: {} })
  const side = f.machine("shown", { shown: parallel({ inner })({}) })
  const model = f.machine("home", {
    home: { open: "page" },
    page: parallel({ side })({ close: "home" }),
  })
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  const [starts, stops] = [", starts side.inner.fade", ", stops side.inner.fade"]
  expect(foretold(app, "open")).toEqual({ asked: starts, did: starts })
  expect(foretold(app, "close")).toEqual({ asked: stops, did: stops })
})

const opening = f.machine("idle", {
  idle: { nudge: f.to("idle"), late: f.after(1000, "expired"), go: "busy" },
  busy: {},
  expired: { go: "busy" },
})
/** What a report that went through JSON gives on the same machine. */
const rerun = (model: object, app: object) => {
  const { sim, ...rest } = reproduce(
    model as typeof opening,
    JSON.parse(JSON.stringify(record(app))),
  )
  return { ...rest, state: sim.get().state }
}

test("a recording runs its timers from the first subscriber on", () => {
  const clock = virtualClock()
  const app = f.actor(opening, { run: "observed", clock })
  clock.advance(5000)
  onTestFinished(app.subscribe(() => {}))
  clock.advance(500)
  app.attempt("go")
  expect(rerun(opening, app)).toEqual({ status: "same", state: "busy" })
})

test("a recording of an actor without subscribers runs no work", () => {
  const clock = virtualClock()
  const app = f.actor(opening, { run: "observed", clock })
  app.attempt("nudge")
  clock.advance(5000)
  app.attempt("go")
  expect(rerun(opening, app)).toEqual({ status: "same", state: "busy" })
})

test("a mapper that threw on the result of a child throws again without a difference", async () => {
  const upload = f.machine("sending", {
    sending: { send: f.task(f.data<{ url: string }>, { done: "sent", fail: "failed" }) },
    sent: f.data<{ url: string }>,
    failed: {},
  })
  const page = (read: (file: { url: string }) => string) =>
    f.machine("open", {
      open: {
        look: f.stay(),
        file: child(upload, {
          done: { sent: f.to("done", (_, file) => read(file)), failed: "open" },
        }),
      },
      done: f.data<string>,
    })
  const broken = page(({ url }) => url.trim())
  const app = f.actor(broken, {
    onError() {},
    children: { file: { tasks: { send: async () => ({}) as { url: string } } } },
  })
  onTestFinished(() => app.stop())
  await vi.advanceTimersByTimeAsync(0)
  app.attempt("look")
  expect(rerun(broken, app)).toEqual({ status: "same", state: "open" })
  expect(
    rerun(
      page(({ url }) => url ?? "none"),
      app,
    ),
  ).toMatchObject({ status: "different", step: 2 })
})

test("explain follows a send from the view of a region", () => {
  const door = f.machine("shut", { shut: { open: "opened" }, opened: { shut: "shut" } })
  const app = f.actor(f.machine("page", { page: parallel({ door })({}) }))
  onTestFinished(() => app.stop())
  const { open } = app.children.door!.view.send
  expect(explain(open!())).toMatch("Accepted: stays in page: door shut → opened.")
  expect(explain(open!())).toMatch("Dropped: it was sent from an earlier shut")
})

test("explain does not say that a child of a paused parent resumed", () => {
  const clock = virtualClock()
  const leaf = f.machine("on", { on: { tick: f.after(50, "on") } })
  const app = f.actor(f.machine("page", { page: { leaf: child(leaf) } }), {
    run: "observed",
    clock,
  })
  const pause = app.subscribe(() => {})
  const kid = app.children.leaf!
  pause()
  onTestFinished(kid.subscribe(() => {}))
  expect(explain(kid)).toMatch("Its work is paused with that of its parent.")
  expect(explain(kid)).not.toMatch("resumes")
  onTestFinished(app.subscribe(() => {}))
  expect(explain(kid)).toMatch(/resumes with its parent, starts tick/)
})

test("explain foretells the end of a region whose state has an empty name", () => {
  const inner = f.machine("", { "": { tick: f.after(50, "") } })
  const app = f.actor(f.machine("page", { page: parallel({ inner })({ close: "home" }), home: {} }))
  onTestFinished(() => app.stop())
  const stops = ", stops inner.tick"
  expect(foretold(app, "close")).toEqual({ asked: stops, did: stops })
})

const seeded = f.machine("open", { open: { finish: "done" }, done: {} })

test("reproduce does not take the throw of one event for that of another", () => {
  const before = f.machine("a", {
    a: { go: "b" },
    b: {
      bad: f.to("c", () => {
        throw new Error("bad data")
      }),
    },
    c: {},
  })
  const app = f.actor(before)
  onTestFinished(() => app.stop())
  app.attempt("go")
  expect(() => app.attempt("bad")).toThrow("bad data")
  expect(rerun(before, app)).toEqual({ status: "same", state: "b" })

  const after = f.machine("a", {
    a: { go: "b" },
    b: {
      kid: child(f.machine("done", { done: {} }), {
        done: {
          done: f.to("c", () => {
            throw new Error("bad child")
          }),
        },
      }),
      bad: "c",
    },
    c: {},
  })
  expect(rerun(after, app)).toEqual({
    status: "different",
    step: 1,
    why: '"bad" came next then, and "kid.done.done" comes next now',
    state: "b",
  })
  const mended = f.machine("a", { a: { go: "b" }, b: { bad: "c" }, c: {} })
  expect(rerun(mended, app)).toMatchObject({
    step: 1,
    why: '"bad" threw Error: bad data then, and does not throw now',
  })
})

test("a mapper that threw when the first subscriber came throws again without a difference", () => {
  const model = f.machine("idle", {
    idle: {
      touch: f.stay(),
      kid: child(f.machine("done", { done: {} }), {
        done: {
          done: f.to("end", () => {
            throw new Error("bad child")
          }),
        },
      }),
      go: "end",
    },
    end: {},
  })
  const app = f.actor(model, { run: "observed", onError() {} })
  app.attempt("touch")
  onTestFinished(app.subscribe(() => {}))
  app.attempt("go")
  expect(rerun(model, app)).toEqual({ status: "same", state: "end" })
})

test("a child that fails to start is a difference only when it did not fail then", () => {
  const page = (kid: object) =>
    f.machine("shut", {
      shut: { open: "page" },
      page: { rows: child(seeded).each(() => kid as string[]), shut: "shut" },
    })
  const [good, bad] = [page(["a"]), page([{}])]
  const app = f.actor(good)
  onTestFinished(() => app.stop())
  app.attempt("open")
  app.attempt("shut")
  expect(rerun(good, app)).toEqual({ status: "same", state: "shut" })
  expect(rerun(bad, app)).toMatchObject({ status: "different", step: 0 })
})

test("reproduce refuses a recording whose phase is unknown", () => {
  const recording = { version: 1, start: { state: "idle" }, steps: [], dropped: 0, phase: "idle" }
  expect(() => reproduce(opening, recording as never)).toThrow("Expected a recording")
})

const lamp = f.machine("off", {
  off: { nudge: f.stay(), press: "on", late: f.after(1000, "off") },
  on: { tick: f.after(5, "off") },
})
/** A recording that a production build made, run again in this one. */
async function shipped(model: typeof lamp, play: () => Promise<object>) {
  vi.stubEnv("NODE_ENV", "production")
  const tape = JSON.parse(JSON.stringify(await play()))
  vi.stubEnv("NODE_ENV", "test")
  const { sim, ...rest } = reproduce(model, tape)
  return { ...rest, state: sim.get().state }
}

test("a production recording hears that its actor resumed", async () => {
  const same = await shipped(lamp, async () => {
    const app = f.actor(lamp, { run: "observed" })
    const pause = app.subscribe(() => {})
    const tape = record(app)
    pause()
    await vi.advanceTimersByTimeAsync(5000)
    app.subscribe(() => {})
    app.attempt("press")
    await vi.advanceTimersByTimeAsync(5)
    return tape
  })
  expect(same).toEqual({ status: "same", state: "off" })
})

test("a production recording that rolls over after a pause runs again", async () => {
  const same = await shipped(lamp, async () => {
    const app = f.actor(lamp, { run: "observed" })
    const pause = app.subscribe(() => {})
    const tape = record(app, { limit: 1 })
    pause()
    await vi.advanceTimersByTimeAsync(0)
    app.subscribe(() => {})
    for (let i = 0; i < 4; i++) app.attempt("nudge")
    await vi.advanceTimersByTimeAsync(0)
    app.attempt("press")
    await vi.advanceTimersByTimeAsync(5)
    return tape
  })
  expect(same).toEqual({ status: "same", state: "off" })
})

test("a production recording of an actor without subscribers runs no work", async () => {
  const same = await shipped(lamp, async () => {
    const app = f.actor(lamp, { run: "observed" })
    const tape = record(app)
    await vi.advanceTimersByTimeAsync(200)
    app.attempt("nudge")
    await vi.advanceTimersByTimeAsync(5000)
    app.attempt("press")
    return tape
  })
  expect(same).toEqual({ status: "same", state: "on" })
})

/** The same machine, whose mapper, guard or timer throws the given value. */
const thrower = (cause: unknown) => {
  const fail = (): never => {
    throw cause
  }
  return f.machine("on", {
    on: {
      go: f.to("off", fail),
      nudge: f.stay(),
      open: "guarded",
      tick: f.after(5, f.to("off", fail)),
      job: f.task({ done: f.to("off", fail), fail: "off" }),
    },
    guarded: { nudge: f.stay(), wait: f.after(100, { when: fail, next: "off" }) },
    off: {},
  })
}
const builds = ["development", "production"] as const
/** What reproduce makes of a recording from either build, after a trip through JSON. */
function rebuilt(build: (typeof builds)[number], model: object, tell: () => object) {
  vi.stubEnv("NODE_ENV", build)
  const tape = JSON.parse(JSON.stringify(tell()))
  vi.stubEnv("NODE_ENV", "test")
  const { sim, ...rest } = reproduce(model as typeof lamp, tape)
  return { ...rest, state: sim.get().state }
}

test("the simulation that reproduce returns throws what its machine throws", () => {
  const model = thrower(new Error("bad mapper"))
  const app = f.actor(model, {
    tasks: { job: async () => {} },
    clock: virtualClock(),
    onError() {},
  })
  onTestFinished(() => app.stop())
  expect(() => app.attempt("go")).toThrow("bad mapper")
  const next = () => reproduce(model, JSON.parse(JSON.stringify(record(app)))).sim
  expect(() => next().advance(5)).toThrow("bad mapper")
  expect(() => next().job("job").resolve(undefined)).toThrow("bad mapper")
  expect(() => next().send({ type: "go" } as never)).toThrow("bad mapper")
  const other = f.machine("on", {
    on: {
      go: "off",
      nudge: f.stay(),
      open: "off",
      tick: f.after(
        5,
        f.to("off", (): never => {
          throw new Error("other mapper")
        }),
      ),
      job: f.task({ done: "off", fail: "off" }),
    },
    off: {},
  })
  const { sim, status } = reproduce(other as never as typeof lamp, record(app))
  expect(status).toBe("different")
  expect(sim.get().state).toBe("off")
})

for (const build of builds) {
  test.each([NaN, undefined, new Error("bad mapper")])(
    `an event that threw %s throws again without a difference, in ${build}`,
    (cause) => {
      const model = thrower(cause)
      const app = f.actor(model, { tasks: { job: async () => {} }, onError() {} })
      onTestFinished(() => app.stop())
      const tell = () => {
        const tape = record(app)
        try {
          app.attempt("go")
        } catch {
          // The recording holds the throw.
        }
        vi.advanceTimersByTime(5)
        return tape
      }
      expect(rebuilt(build, model, tell)).toEqual({ status: "same", state: "on" })
    },
  )

  test(`an event that threw is a difference for a machine that takes it, in ${build}`, () => {
    const tell = () => {
      const app = f.actor(thrower(new Error("bad")), {
        tasks: { job: async () => {} },
        onError() {},
      })
      onTestFinished(() => app.stop())
      const tape = record(app)
      expect(() => app.attempt("go")).toThrow("bad")
      return tape
    }
    const mended = f.machine("on", { on: { go: "off" }, off: {} })
    expect(rebuilt(build, mended, tell)).toEqual({
      status: "different",
      step: 0,
      why: '"go" threw Error: bad then, and does not throw now',
      state: "off",
    })
  })

  test(`a guard that threw when a subscriber came throws again without a difference, in ${build}`, () => {
    const model = f.machine("on", {
      on: {
        wait: f.after(100, {
          when: () => {
            throw new Error("bad guard")
          },
          next: "off",
        }),
      },
      off: { nudge: f.stay() },
    })
    const first = () => {
      const app = f.actor(model, { run: "observed" })
      const tape = record(app)
      expect(() => app.subscribe(() => {})).toThrow("bad guard")
      app.attempt("nudge")
      return tape
    }
    const later = () => {
      const app = f.actor(model, { run: "observed" })
      const tape = record(app)
      app.attempt("nudge")
      expect(() => app.subscribe(() => {})).toThrow("bad guard")
      app.attempt("nudge")
      return tape
    }
    expect(rebuilt(build, model, first)).toEqual({ status: "same", state: "on" })
    expect(rebuilt(build, model, later)).toEqual({ status: "same", state: "on" })
    const fixed = f.machine("on", {
      on: { wait: f.after(100, "off") },
      off: { nudge: f.stay() },
    })
    const late = () => {
      const app = f.actor(fixed, { run: "observed" })
      const tape = record(app)
      app.attempt("nudge")
      onTestFinished(app.subscribe(() => {}))
      return tape
    }
    expect(rebuilt(build, model, late)).toMatchObject({
      status: "different",
      why: "Error: bad guard followed",
    })
  })

  test(`two guards that throw the same error are two throws, in ${build}`, () => {
    const shared = new Error("bad guard")
    const when = (): never => {
      throw shared
    }
    const kid = f.machine("on", { on: { tick: f.after(5, { when, next: "off" }) }, off: {} })
    const model = f.machine("on", {
      on: { left: child(kid), right: child(kid) },
    })
    const tell = () => {
      const app = f.actor(model, { run: "observed", onError() {} })
      const tape = record(app)
      app.subscribe(() => {})
      expect(tape.steps.filter(({ status }) => status === "failed")).toHaveLength(2)
      return tape
    }
    expect(rebuilt(build, model, tell)).toEqual({ status: "same", state: "on" })
  })

  test(`a direct send that throws starts no work again, in ${build}`, () => {
    const fail = (): never => {
      throw new Error("bad mapper")
    }
    const kid = f.machine("on", {
      on: { tick: f.after(5, { when: fail, next: "off" }) },
      off: {},
    })
    const model = f.machine("on", { on: { go: f.to("off", fail), kid: child(kid) }, off: {} })
    const tell = () => {
      const app = f.actor(model, { onError() {} })
      onTestFinished(() => app.stop())
      const tape = record(app)
      expect(() => app.attempt("go")).toThrow("bad mapper")
      return tape
    }
    expect(rebuilt(build, model, tell)).toEqual({ status: "same", state: "on" })
  })

  test(`a step limit that a subscriber hits is recorded once, in ${build}`, () => {
    vi.stubEnv("NODE_ENV", build)
    const done = f.machine("done", { done: {} })
    const model = f.machine("on", { on: { kid: child(done, { done: { done: f.to("on") } }) } })
    const app = f.actor(model, { run: "observed" })
    const tape = record(app)
    expect(() => app.subscribe(() => {})).toThrow(f.FeedbackLoop)
    expect(tape.steps.filter(({ status }) => status === "failed")).toHaveLength(1)
  })

  test(`an actor that was restored and never ran has no children or work, in ${build}`, () => {
    const model = f.machine("here", {
      here: {
        nudge: f.stay(),
        door: child(lamp),
        load: f.task({ done: "gone", fail: "gone", onUnsubscribe: "finish" }),
      },
      gone: {},
    })
    const restore = { state: "here", children: { door: { state: "on", children: {} } } }
    vi.stubEnv("NODE_ENV", build)
    const app = f.actor(model, {
      run: "observed",
      restore: restore as never,
      tasks: { load: () => new Promise<never>(() => {}) },
    })
    const tape = record(app)
    app.attempt("nudge")
    expect(tape.phase).toBe("waiting")
    const { status, sim } = reproduce(model, tape)
    expect([status, sim.children.door, sim.pending]).toEqual(["same", undefined, []])
    onTestFinished(app.subscribe(() => {}))
    vi.advanceTimersByTime(5)
    const later = reproduce(model, tape)
    expect([later.status, later.sim.children.door!.get().state]).toEqual(["same", "off"])
  })

  test(`work of a state that a paused actor entered waits for a subscriber, in ${build}`, () => {
    const model = f.machine("off", {
      off: { go: "calls" },
      calls: {
        nudge: f.stay(),
        all: batch<number>()(() => [] as string[], { done: "done", fail: "off" }),
      },
      done: {},
    })
    const tell = () => {
      const app = f.actor(model, { run: "observed", tasks: { all: async () => 1 } })
      app.subscribe(() => {})()
      app.attempt("go")
      const tape = record(app, { limit: 1 })
      app.attempt("nudge")
      return tape
    }
    expect(rebuilt(build, model, tell).status).toBe("same")
  })

  test(`a recording that starts in a pause still has the children, in ${build}`, () => {
    const door = f.machine("shut", {
      shut: { open: "open" },
      open: { close: "shut", swing: f.after(5, "shut") },
    })
    const model = f.machine("here", {
      here: {
        door: child(door),
        rows: child(door).each(() => [1, "1"]),
        load: f.task({ done: "gone", fail: "gone" }),
      },
      gone: {},
    })
    const tell = () => {
      const app = f.actor(model, {
        run: "observed",
        tasks: { load: async () => {} },
      })
      const leave = app.subscribe(() => {})
      app.children.door!.attempt("open")
      leave()
      const tape = record(app, { limit: 1 })
      app.children.door!.attempt("close")
      app.children.rows!.get("1")!.attempt("open")
      app.children.door!.attempt("open")
      onTestFinished(app.subscribe(() => {}))
      vi.advanceTimersByTime(5)
      return tape
    }
    expect(rebuilt(build, model, tell)).toEqual({ status: "same", state: "here" })
  })
}

test("reproduce tells the keys 1, '1' and 1n apart", () => {
  const row = f.machine("on", { on: { tick: f.after(5, "off") }, off: {} })
  const list = (ids: readonly (string | number | bigint)[]) =>
    f.machine("on", { on: { rows: child(row).each(() => ids) } })
  const clock = virtualClock()
  const app = f.actor(list([1, "1"]), { clock })
  onTestFinished(() => app.stop())
  clock.advance(5)
  expect(rerun(list([1, "1"]), app)).toEqual({ status: "same", state: "on" })
  for (const [other, name] of [
    ["1", '"1"'],
    [1n, "1n"],
  ] as const)
    expect(rerun(list([other, 1]), app)).toMatchObject({
      status: "different",
      why: `"tick.after" in rows[1] came next then, and "tick.after" in rows[${name}] comes next now`,
    })
})

test("recorders of a production actor come and go without a trace in each other", () => {
  vi.stubEnv("NODE_ENV", "production")
  const door = f.machine("shut", { shut: { open: "open" }, open: { close: "shut" } })
  const model = f.machine("on", { on: { nudge: f.stay(), door: child(door) } })
  const app = f.actor(model, { run: "observed" })
  const leave = app.subscribe(() => {})
  const seen = ({ steps }: ReturnType<typeof record>) =>
    steps.map(({ status, event }) => event?.type ?? status)
  const old = record(app)
  old.stop()
  const kid = record(app.children.door!)
  const [all, twin] = [record(app), record(app)]
  app.children.door!.attempt("open")
  old.stop()
  kid.stop()
  twin.stop()
  app.children.door!.attempt("close")
  leave()
  app.subscribe(() => {})
  app.attempt("nudge")
  expect(seen(old)).toEqual([])
  expect(seen(kid)).toEqual(["open"])
  expect(seen(twin)).toEqual(["open"])
  expect(seen(all)).toEqual(["open", "close", "paused", "paused", "resumed", "resumed", "nudge"])
  app.stop()
})

test("a child starts where it did then, also after one of the same name was restored", () => {
  const row = f.machine({ state: "on", data: 0 }, { on: f.data<number> })
  const model = f.machine("list", {
    list: { row: child(row), leave: "away" },
    away: { back: "list" },
  })
  const restore = {
    state: "list",
    children: { row: { state: "on", data: 7, children: {} } },
  }
  const app = f.actor(model, { restore: restore as never })
  onTestFinished(() => app.stop())
  app.attempt("leave")
  app.attempt("back")
  const { sim } = reproduce(model, record(app))
  expect(app.children.row!.get().data).toBe(0)
  expect(sim.children.row!.get().data).toBe(0)
})

test("a stopped production recording leaves nothing in the actor", async () => {
  setFlagsFromString("--expose-gc")
  const collect = runInNewContext("gc") as () => void
  vi.stubEnv("NODE_ENV", "production")
  const note = f.machine("on", { on: { write: f.stay((_data, _note: { text: string }) => {}) } })
  const model = f.machine("on", {
    on: { ping: f.stay((_data, _ping: { n: number }) => {}), note: child(note) },
  })
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  const refs = (() => {
    const tape = record(app)
    const [ping, write] = [{ n: 1 }, { text: "a" }]
    app.attempt("ping", ping)
    app.children.note!.attempt("write", write)
    tape.stop()
    return [new WeakRef(ping), new WeakRef(write)]
  })()
  // The next turn of the event loop lets go of weak references that were just read.
  vi.useRealTimers()
  await new Promise((done) => setTimeout(done))
  collect()
  expect(refs.map((ref) => ref.deref())).toEqual([undefined, undefined])
  expect(app.children.note!.get()).toEqual({ state: "on" })
})

test("a closed child does not keep a stopped production recording, nor show it", async () => {
  setFlagsFromString("--expose-gc")
  const collect = runInNewContext("gc") as () => void
  vi.stubEnv("NODE_ENV", "production")
  const model = f.machine("on", {
    on: { ping: f.stay((_data, _ping: { n: number }) => {}), lamp: child(lamp), leave: "off" },
    off: {},
  })
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  const closed = app.children.lamp!
  const ref = (() => {
    const tape = record(app)
    const ping = { n: 1 }
    app.attempt("ping", ping)
    app.attempt("leave")
    tape.stop()
    return new WeakRef(ping)
  })()
  expect(record(closed).steps).toEqual([])
  vi.useRealTimers()
  await new Promise((done) => setTimeout(done))
  collect()
  expect(ref.deref()).toBeUndefined()
})
