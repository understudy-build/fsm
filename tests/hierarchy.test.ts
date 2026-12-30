import * as v from "valibot"
import { expect, expectTypeOf, test } from "vitest"

import { player } from "../examples/player.js"
import { child, history, join, nest } from "../src/compose.js"
import * as f from "../src/index.js"
import * as persist from "../src/persist.js"
import { analyze, replay, simulate, verify, virtualClock } from "../src/verify.js"
import { emit } from "../src/workflow.js"
import { accepted, at } from "./record.js"

test("group targets enter their initial leaf, with inherited edges visible to the graph", () => {
  const playing = player.next.play().next.ready()
  expectTypeOf(playing.state).toEqualTypeOf<"active.playing">()
  expect(at(playing.next.seek().next.pause())).toEqual({ state: "paused" })
  expect(player.step("active.seeking", "wait").state).toBe("active.buffering")
  expect(player.attempt("paused", "ready")).toEqual({ status: "ignored" })
  expect(analyze(player).unreachable).toEqual([])
  expect(verify(player)).toMatchObject({ status: "checked", uncovered: [] })
  const sim = simulate(player)
  sim.send("play")
  sim.advance(3500)
  sim.send("ready")
  expect(sim.next).toBeUndefined()
  sim.send("wait")
  sim.advance(4000)
  expect(sim.get()).toEqual({ state: "failed" })
  expect(simulate(player, sim.trace).get()).toEqual(sim.get())
  expect(
    replay(
      player,
      sim.steps.map((s) => s.event),
    ).at(-1)?.step,
  ).toMatchObject({ ...sim.get() })
})

test("nested initial paths resolve at the declaring scope and local refusals consume the event", () => {
  const editor = f.machine("open", {
    open: nest("menu", {
      menu: nest("empty", {
        empty: { choose: "selected", escape: f.stay(() => f.refuse("required")) },
        selected: {},
      })({ escape: "empty", close: "outside" }),
      empty: { pick: "menu" },
    })({ reset: "empty", close: "closed" }),
    outside: { clear: "empty" },
    closed: {},
    empty: {},
  })
  expectTypeOf(editor.initial.state).toEqualTypeOf<"open.menu.empty">()
  expect(editor.next.escape()).toEqual({ status: "refused", reason: "required" })
  const selected = editor.next.choose()
  expect(at(selected.next.escape())).toEqual(editor.initial)
  expect(selected.next.reset().state).toBe("open.empty")
  expect(selected.next.close().state).toBe("outside")
  expect(selected.next.reset().next.close().state).toBe("closed")
  const read = (state: f.StateOf<typeof editor>) => {
    if (editor.groups["open.menu"].matches(state)) {
      expectTypeOf(state.state).toEqualTypeOf<"open.menu.empty" | "open.menu.selected">()
      return true
    }
    return false
  }
  expect(read(at(selected))).toBe(true)
  expect(read(at(selected.next.reset()))).toBe(false)
})

const dialog = f.machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })

test("overriding an event cannot silently remove work along a nested path", () => {
  const active = nest("a", {
    a: { next: "b" },
    b: nest("ready", { ready: { deadline: "done" } })(),
  })({ deadline: f.after(5, "done") })
  // @ts-expect-error a descendant event would shadow the parent timer
  expect(() => f.machine("active", { active, done: {} })).toThrow("deadline")
  const editor = nest("draft", { draft: { close: child(dialog) } })({ close: "done", exit: "done" })
  // @ts-expect-error a child declaration cannot replace an inherited event
  expect(() => f.machine("editor", { editor, done: {} })).toThrow("close")
})

const session = f.machine("closed", {
  closed: { open: "inside" },
  inside: nest("one", {
    one: { next: "two", local: f.after(25, "expired") },
    two: { prev: "one" },
  })({
    close: "closed",
    lamp: child(dialog),
    token: f.task({ done: "ended", fail: "expired" }),
    deadline: f.after(100, "expired"),
  }),
  expired: {},
  ended: {},
})

test("a parent owns one task, child and deadline through sibling visits and drops them on exit", () => {
  const clock = virtualClock()
  const signals: AbortSignal[] = []
  const app = f.actor(session, {
    clock,
    tasks: {
      token: (_, { signal }) => {
        signals.push(signal)
        return new Promise<void>(() => {})
      },
    },
  })
  app.attempt("open")
  const lamp = app.children.lamp!
  lamp.attempt("toggle")
  clock.advance(20)
  app.attempt("next")
  expect(app.children.lamp).toBe(lamp)
  expect(lamp.get()).toEqual({ state: "on" })
  expect(signals).toHaveLength(1)
  expect(clock.pending).toBe(1)
  clock.advance(80)
  expect(app.get()).toEqual({ state: "expired" })
  expect(signals[0]?.aborted).toBe(true)
  expect(lamp.attempt("toggle")).toEqual({ status: "stale" })
  app.stop()
  const sim = simulate(session)
  sim.send("open")
  const old = sim.job("token")
  sim.send("next")
  sim.send("close")
  sim.send("open")
  expect(old.resolve()).toBe(false)
  const current = sim.job("token")
  sim.send("next")
  expect(current.resolve()).toBe(true)
  expect(simulate(session, sim.trace).get()).toEqual({ state: "ended" })
})

const book = f.machine("closed", {
  closed: { resume: history("open"), reset: "open" },
  open: nest("cover", {
    cover: { read: "reading" },
    reading: nest("page", {
      page: f.on(f.data<{ page: number }>, { turn: f.to("page") }),
    })(),
  })({ close: "closed" }),
})

test("deep history belongs to the plain state and preserves the exact leaf and fields", () => {
  const first = book.next.resume()
  expect(first.state).toBe("open.cover")
  const closed = book.next.reset().next.read({ page: 5 }).next.close()
  expect(closed.history?.open).toEqual({ state: "open.reading.page", data: { page: 5 } })
  const restored = closed.next.resume()
  expect(restored.state).toBe("open.reading.page")
  expect(closed.next.reset().state).toBe("open.cover")
  expect(at(book.step(at(closed), "resume"))).toEqual(at(restored))
  expect(at(book.next.resume())).toEqual({ state: "open.cover" })
  expect(
    replay(book, ["resume", { type: "read", data: { page: 5 } }, "close", "resume"]).at(-1)?.step,
  ).toMatchObject({ ...at(restored) })
})

test("parent requests use the entry fields once and route their result from the latest sibling", () => {
  const doc = f.data<{ id: string }>
  const model = f.machine("closed", {
    closed: { open: "editor" },
    editor: nest("writing", {
      writing: f.on(doc, { preview: f.to("preview", ({ id }) => ({ id })) }),
      preview: doc,
    })({
      lookup: f.task({ input: "id", done: "ready", fail: "closed" }),
    }),
    ready: f.data<{ title: string }>,
  })
  const sim = simulate(model)
  sim.send("open", { id: "42" })
  const lookup = sim.job("lookup")
  expectTypeOf(lookup.input).toEqualTypeOf<string>()
  expect(lookup.input).toBe("42")
  sim.send("preview")
  expect(lookup.resolve({ title: "Note" })).toBe(true)
  expect(sim.get()).toEqual({ state: "ready", data: { title: "Note" } })
})

test("history and a partially completed join round-trip through the tree codec", async () => {
  const model = f.machine("active", {
    active: nest("first", {
      first: { next: "second" },
      second: {},
      ready: f.discard,
    })({ join: join({ left: [dialog, "on"], right: [dialog, "on"] }, "ready"), close: "closed" }),
    closed: { resume: history("active") },
  })
  const store = persist.tree(model)
  const app = f.actor(model)
  app.attempt("next")
  app.attempt("close")
  app.attempt("resume")
  app.children.left!.attempt("toggle")
  const saved = await store.save(app)
  if (saved.status !== "ok") throw Error(saved.status)
  app.stop()
  const restored = await store.restore(saved.value)
  if (restored.status !== "ok") throw Error(restored.status)
  const next = f.actor(model, { restore: restored.value })
  const second = { state: "active.second", history: { active: { state: "active.second" } } }
  expect(at(restored.value)).toEqual(second)
  expect(next.get()).toEqual(second)
  expect(next.children.left).toBeUndefined()
  next.children.right!.attempt("toggle")
  expect(next.get().state).toBe("active.ready")
  expect((await store.save(next)).status).toBe("ok")
  next.stop()
  const wrong = saved.value.replace("active.second", "active.typo")
  expect((await store.restore(wrong)).status).toBe("invalid")
})

test("a one-leaf group owns work across re-entry while leaf actions expire", () => {
  const model = f.machine("inside", {
    inside: nest("edit", { edit: { reset: f.to("edit") } })({
      timer: f.after(100, "outside"),
      lamp: child(dialog),
    }),
    outside: {},
  })
  const clock = virtualClock()
  const app = f.actor(model, { clock })
  const lamp = app.children.lamp!
  lamp.attempt("toggle")
  const reset = app.view.send.reset!
  clock.advance(60)
  reset()
  expect(reset()).toEqual({ status: "stale" })
  expect(app.children.lamp).toBe(lamp)
  clock.advance(40)
  expect(app.get()).toEqual({ state: "outside" })
  expect(lamp.attempt("toggle")).toEqual({ status: "stale" })
  app.stop()
})

test("history restores schema outputs without reapplying the input transform", () => {
  const model = f.machine("active", {
    active: nest("home", {
      home: { open: "article" },
      article: f.schema(
        v.pipe(
          v.object({ raw: v.string() }),
          v.transform(({ raw }) => ({ id: Number(raw) })),
        ),
      ),
    })({ close: "closed" }),
    closed: { resume: history("active") },
  })
  const closed = accepted(model.next.open({ raw: "12" })).next.close()
  expect(at(accepted(closed.next.resume()))).toMatchObject({
    state: "active.article",
    data: { id: 12 },
  })
})

test("history is stored beside the data, so a mapper and a schema only see their own data", () => {
  const seen: unknown[] = []
  const model = f.machine("open", {
    open: nest("edit", { edit: { close: "closed" } })(),
    closed: nest("waiting", { waiting: f.data<{ history: number }> })({
      save: f.to("idle", (data) => {
        seen.push(data)
        return data
      }),
    }),
    idle: f.on(f.schema(v.strictObject({ history: v.number() })), { resume: history("open") }),
  })
  const idle = accepted(model.next.close({ history: 1 }).next.save())
  expect(seen).toEqual([{ history: 1 }])
  expect(at(idle)).toEqual({
    state: "idle",
    data: { history: 1 },
    history: { open: { state: "open.edit" } },
  })
  expect(idle.next.resume().state).toBe("open.edit")
})

test("history of one group survives a visit to another", () => {
  const pages = { first: { turn: "second" }, second: {} } as const
  const desk = f.machine("away", {
    away: { mail: history("mail"), notes: history("notes") },
    mail: nest("first", pages)({ leave: "away" }),
    notes: nest("first", pages)({ leave: "away" }),
  })
  const app = f.actor(desk)
  for (const event of ["mail", "turn", "leave", "notes", "leave", "mail"])
    expect(app.attempt(event as never)).toMatchObject({ status: "accepted" })
  expect(app.get()).toMatchObject({
    state: "mail.second",
    history: { mail: { state: "mail.second" }, notes: { state: "notes.first" } },
  })
  app.stop()
})

test("a group names the state or the row that it cannot use", () => {
  const start = (states: object, initial = "x") =>
    f.machine("active", { active: nest(initial as "x", states as { x: {} })() })
  expect(() => start({ x: {} }, "y")).toThrow("Unknown group initial state y")
  expect(() => start({ x: {}, "y.z": {} })).toThrow("Expected a single state name: y.z")
  expect(() => start({ x: {}, "": {} })).toThrow("Expected a single state name: ")
  expect(() => start({ x: [] })).toThrow('Expected an event table for "active.x"')
  expect(() => f.machine("active", { active: nest("x", { x: {} })([] as never) })).toThrow(
    'Expected an event table for "active"',
  )
  const lost = { active: nest("x", { x: {} })({ go: history("gone") }) }
  expect(() => f.machine("active", lost as never)).toThrow("Unknown history group gone")
})

test("malformed nested handlers identify the failing row", () => {
  // @ts-expect-error a null branch is invalid JavaScript input
  expect(() => f.machine("active", { active: nest("x", { x: { go: null } })() })).toThrow(
    "Missing mapper at active.x.go",
  )
})

test("nested work leaves the inner scope independently and rekeys on sibling input changes", () => {
  const page = f.machine("closed", {
    closed: { open: "account" },
    account: nest("details", {
      details: nest("info", {
        info: f.on(f.data<{ team: string }>, { back: "home" }),
      })({ detail: f.task({ done: "closed", fail: "closed" }) }),
      home: f.on(f.data<{ team: string }>, { edit: "details" }),
    })({ close: "closed", profile: f.task({ input: "team", done: "closed", fail: "closed" }) }),
  })
  const profiles: [string, AbortSignal][] = []
  const details: AbortSignal[] = []
  const app = f.actor(page, {
    tasks: {
      detail: (_, { signal }) => {
        details.push(signal)
        return new Promise<void>(() => {})
      },
      profile: (team, { signal }) => {
        profiles.push([team, signal])
        return new Promise<void>(() => {})
      },
    },
  })
  app.attempt("open", { team: "A" })
  app.attempt("back", { team: "A" })
  expect(details[0]?.aborted).toBe(true)
  expect(profiles).toHaveLength(1)
  expect(profiles[0]?.[1].aborted).toBe(false)
  app.attempt("edit", { team: "B" })
  expect(profiles.map(([team, signal]) => [team, signal.aborted])).toEqual([
    ["A", true],
    ["B", false],
  ])
  app.attempt("close")
  expect(details[1]?.aborted).toBe(true)
  expect(profiles[1]?.[1].aborted).toBe(true)
  app.stop()
})

test("history is plain data that a snapshot and a tree save and restore", () => {
  const page = v.strictObject({ page: v.number() })
  const states = { "open.reading.page": page }
  const closed = book.next.reset().next.read({ page: 5 }).next.close()
  const saved = {
    state: "closed",
    history: { open: { state: "open.reading.page", data: { page: 5 } } },
  }
  expect(at(closed)).toEqual(saved)
  expect(JSON.parse(JSON.stringify(at(closed)))).toEqual(saved)

  const snap = persist.snapshot(book, { states })
  // A step carries the state it committed.
  const text = snap.save(closed)
  if (text.status !== "ok") throw Error(text.status)
  const restored = snap.restore(text.value)
  if (restored.status !== "ok") throw Error(restored.status)
  expect(restored.value).toEqual(saved)
  const app = f.actor(book, { initial: restored.value })
  app.attempt("resume")
  expect(app.get()).toMatchObject({ state: "open.reading.page", data: { page: 5 } })
  app.stop()

  const tree = persist.tree(book, { states })
  const reader = f.actor(book)
  reader.attempt("reset")
  reader.attempt("read", { page: 9 })
  reader.attempt("close")
  const kept = tree.save(reader)
  if (kept.status !== "ok") throw Error(kept.status)
  reader.stop()
  const position = tree.restore(kept.value)
  if (position.status !== "ok") throw Error(position.status)
  const resumed = f.actor(book, { restore: position.value })
  expect(resumed.get().state).toBe("closed")
  resumed.attempt("resume")
  expect(resumed.get()).toMatchObject({ state: "open.reading.page", data: { page: 9 } })
  resumed.stop()
})

test("outputs survive history recording on group exit", () => {
  const emitted = f.machine("open", {
    open: nest("page", {
      page: { close: f.to("closed", () => emit(undefined, { type: "left" })) },
    })(),
    closed: { resume: history("open") },
  })
  const outputs: string[] = []
  const live = f.actor(emitted, { onOutput: ({ type }) => outputs.push(type) })
  live.attempt("close")
  expect(outputs).toEqual(["left"])
  expect(live.get()).toEqual({ state: "closed", history: { open: { state: "open.page" } } })
  live.stop()
})

test("verification distinguishes states that differ only in saved history", () => {
  const events = (page: number) =>
    [
      "resume",
      "reset",
      "close",
      { type: "read", data: { page: 5 } },
      { type: "turn", data: { page } },
    ] as const
  expect(
    verify(book, {
      events: events(6),
      invariants: {
        underSix: (state) => state.state !== "open.reading.page" || state.data.page < 6,
      },
    }),
  ).toMatchObject({ status: "broken", kind: "state", invariant: "underSix" })
  const full = verify(book, { events: events(5) })
  expect(full).toMatchObject({ status: "checked", uncovered: [] })
  expect(full.states).toBeGreaterThan(3)
})
