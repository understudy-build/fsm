import { expect, test, vi } from "vitest"

import { deadline, debounce, watch } from "../src/activities.js"
import { child, history, nest, parallel } from "../src/compose.js"
import * as f from "../src/index.js"
import { explain } from "../src/inspect.js"
import { when } from "../src/workflow.js"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.on(f.data<{ city: string; note?: string }>, {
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
      f.stay(() => f.refuse("Empty")),
    ],
  }),
  failed: f.on(f.data<{ city: string }>, { retry: f.to("loading", (data) => data) }),
  saved: {},
})

test("describes each state of a machine that never ran", () => {
  expect(explain(search)).toMatchInlineSnapshot(`
    "Starts in idle.

    idle
      search  → loading, stores the data of the event, starts slow, lookup

    loading
      search   enters loading again, stores the data of the event, restarts slow, lookup
      cancel   → idle
      note     stays in loading, changes its data
      slow     timer, fires 5 s after entry
        after  → failed
      lookup   task, starts on entry with "city", and starts over when "city" changes
        done   → ready, stores the task result
        fail   → failed

    ready
      search  → loading, stores the data of the event, starts slow, lookup
      save    1. → saved
              2. stays in ready, changes its data

    failed
      retry  → loading, starts slow, lookup

    saved
      nothing leaves this state

    A state takes no event that it does not list.
    Numbered branches are tried in order, until one takes the event.
    Leaving a state, or entering it again, stops its work. Late replies and clicks from before do nothing."
  `)
})

test("narrows the description to one event or one task", () => {
  expect(explain(search, "search")).toMatchInlineSnapshot(`
    "Starts in idle.

    idle
      search  → loading, stores the data of the event, starts slow, lookup

    loading
      search  enters loading again, stores the data of the event, restarts slow, lookup

    ready
      search  → loading, stores the data of the event, starts slow, lookup

    A state takes no event that it does not list.
    Leaving a state, or entering it again, stops its work. Late replies and clicks from before do nothing."
  `)
  expect(explain(search, "lookup")).toMatchInlineSnapshot(`
    "Starts in idle.

    loading
      lookup  task, starts on entry with "city", and starts over when "city" changes
        done  → ready, stores the task result
        fail  → failed

    A state takes no event that it does not list.
    Leaving a state, or entering it again, stops its work. Late replies and clicks from before do nothing."
  `)
  expect(explain(search, "serch")).toBe('No state takes "serch". Did you mean "search"?')
})

test("tells which stays start a task over, as the running machine does", () => {
  vi.useFakeTimers()
  const calls: string[] = []
  const app = f.actor(search, {
    tasks: { lookup: (city) => (calls.push(city), new Promise<{ place: string }>(() => {})) },
  })
  app.view.send.search?.({ city: "Paris" })
  app.view.send.note?.("again")
  expect(calls).toEqual(["Paris"])
  app.view.send.search?.({ city: "Paris" })
  expect(calls).toEqual(["Paris", "Paris"])
  app.stop()
  vi.useRealTimers()
})

test("quotes guards and keys, and names what each kind of work waits for", () => {
  const model = f.machine(
    { state: "open", data: { id: 1, tries: 0, at: 5000 } },
    {
      open: f.on(f.data<{ id: number; tries: number; at: number }>, {
        tick: f.stay((data) => ({ ...data, tries: data.tries + 1 })),
        read: f.task({
          when: ({ tries }) => tries < 3,
          key: ({ id }) => id,
          done: "closed",
          fail: "closed",
        }),
        idle: debounce(400, "closed"),
        due: deadline(({ at }) => at, "closed"),
        feed: watch<number>()({ input: "id", each: f.stay((data, id) => ({ ...data, id })) }),
        full: when(({ tries }) => tries > 9, "closed"),
      }),
      closed: {},
    },
  )
  expect(explain(model)).toMatchInlineSnapshot(`
    "Starts in open.

    open
      tick     stays in open, changes its data
      full     automatic, as soon as ({ tries }) => tries > 9: → closed
      idle     timer, fires 400 ms after the last event
        after  → closed
      due      timer, fires at the time in its data
        after  → closed
      read     task, starts on entry, and starts over when ({ id }) => id changes, only while ({ tries }) => tries < 3
        done   → closed
        fail   → closed
      feed     stream, starts on entry with "id", and starts over when "id" changes
        each   stays in open, changes its data

    closed
      nothing leaves this state

    A state takes no event that it does not list.
    Leaving a state, or entering it again, stops its work. Late replies and clicks from before do nothing."
  `)
})

test("follows groups, children and regions", () => {
  const toggle = f.machine("off", {
    off: { flip: "on" },
    on: { flip: "off", hide: f.after(3000, "off") },
  })
  const player = f.machine("paused", {
    paused: { play: "active", resume: history("active") },
    active: nest("buffering", {
      buffering: { ready: "playing" },
      playing: { wait: "buffering", again: f.to("playing"), slow: f.after(500, "buffering") },
    })({ pause: "paused", screen: "screen", limit: f.after(9000, "paused") }),
    screen: parallel({ left: toggle, right: toggle }),
  })
  const page = f.machine("shown", {
    shown: { player: child(player, { done: { paused: "gone" } }) },
    gone: {},
  })
  expect(explain(page)).toMatchInlineSnapshot(`
    "Starts in shown.

    shown
      player    child machine, starts on entry
        paused  → gone, keeps any data the child returns

    gone
      nothing leaves this state

    Child player starts in paused.

    paused
      play    → active.buffering, starts limit
      resume  → the last state of active, or active.buffering

    active.buffering
      pause    → paused
      screen   → screen
      ready    → active.playing, starts slow
      limit    timer, fires 9 s after entry to active
        after  → paused

    active.playing
      pause    → paused
      screen   → screen
      wait     → active.buffering
      again    enters active.playing again, restarts slow
      limit    timer, fires 9 s after entry to active
        after  → paused
      slow     timer, fires 500 ms after entry
        after  → active.buffering

    screen
      flip   goes to the regions left, right
      left   region, starts on entry
      right  region, starts on entry

    Region left, region right starts in off.

    off
      flip  → on, starts hide

    on
      flip     → off
      hide     timer, fires 3 s after entry
        after  → off

    A state takes no event that it does not list.
    Leaving a state, or entering it again, stops its work. Late replies and clicks from before do nothing."
  `)
})

test("describes results kept by plain rows and omitted by discard", () => {
  const model = f.machine("reading", {
    reading: { read: f.run(async () => 1, { done: "ready", fail: "failed" }) },
    ready: { save: f.run(async () => 2, { done: "saved", fail: "failed" }) },
    saved: f.discard,
    failed: {},
  })
  expect(explain(model, "read")).toContain("→ ready, stores the task result")
  expect(explain(model, "read")).not.toContain("→ failed, stores")
  expect(explain(model, "save")).not.toContain("→ saved, stores")
})
