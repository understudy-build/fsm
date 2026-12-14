import * as v from "valibot"
import * as persist from "../src/persist.js"
import { expect, expectTypeOf, test } from "vitest"
import * as f from "../src/index.js"
import { analyze, replay, simulate, verify, virtualClock } from "../src/verify.js"
import { player } from "../examples/player.js"

test("group targets enter their initial leaf, with inherited edges visible to the graph", () => {
  const playing = player.next.play().next.ready()
  expectTypeOf(playing.state._tag).toEqualTypeOf<"active.playing">()
  expect(playing.next.seek().next.pause().state).toEqual({ _tag: "paused" })
  expect(player.step("active.seeking", "wait").state._tag).toBe("active.buffering")
  expect(player.attempt("paused", "ready")).toEqual({ _tag: "ignored" })
  expect(analyze(player).unreachable).toEqual([])
  expect(verify(player)).toMatchObject({ _tag: "checked", uncovered: [] })
  const sim = simulate(player)
  sim.send("play")
  sim.advance(3500)
  sim.send("ready")
  expect(sim.next).toBeUndefined()
  sim.send("wait")
  sim.advance(4000)
  expect(sim.get()).toEqual({ _tag: "failed" })
  expect(simulate(player, sim.trace).get()).toEqual(sim.get())
  expect(
    replay(
      player,
      sim.steps.map((s) => s.event),
    ).at(-1)?.step,
  ).toMatchObject({ state: sim.get() })
})

test("nested initial paths resolve at the declaring scope and local refusals consume the event", () => {
  const editor = f.machine("open", {
    open: f.nest("menu", {
      menu: f.nest("empty", {
        empty: { choose: "selected", escape: f.stay(() => f.refuse("required")) },
        selected: {},
      })({ escape: "empty", close: "outside" }),
      empty: { pick: "menu" },
    })({ reset: "empty", close: "closed" }),
    outside: {},
    closed: {},
    empty: {},
  })
  expectTypeOf(editor.initial._tag).toEqualTypeOf<"open.menu.empty">()
  expect(editor.next.escape()).toEqual({ _tag: "refused", reason: "required" })
  const selected = editor.next.choose()
  expect(selected.next.escape().state).toEqual(editor.initial)
  expect(selected.next.reset().state._tag).toBe("open.empty")
  expect(selected.next.close().state._tag).toBe("outside")
  expect(selected.next.reset().next.close().state._tag).toBe("closed")
  const read = (state: f.StateOf<typeof editor>) => {
    if (editor.groups["open.menu"].matches(state)) {
      expectTypeOf(state._tag).toEqualTypeOf<"open.menu.empty" | "open.menu.selected">()
      return true
    }
    return false
  }
  expect(read(selected.state)).toBe(true)
  expect(read(selected.next.reset().state)).toBe(false)
})

const dialog = f.machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })

test("overriding an event cannot silently remove work along a nested path", () => {
  const active = f.nest("a", {
    a: { next: "b" },
    b: f.nest("ready", { ready: { deadline: "done" } })(),
  })({ deadline: f.after(5, "done") })
  // @ts-expect-error a descendant event would shadow the parent timer
  expect(() => f.machine("active", { active, done: {} })).toThrow("deadline")
  const editor = f.nest("draft", { draft: { close: f.child(dialog) } })({ close: "done" })
  // @ts-expect-error a child declaration cannot replace an inherited event
  expect(() => f.machine("editor", { editor, done: {} })).toThrow("close")
})

const session = f.machine("closed", {
  closed: { open: "inside" },
  inside: f.nest("one", {
    one: { next: "two", local: f.after(25, "expired") },
    two: { prev: "one" },
  })({
    close: "closed",
    lamp: f.child(dialog),
    token: f.task({ done: "ended", fail: "expired" }),
    deadline: f.after(100, "expired"),
  }),
  expired: {},
  ended: {},
})

test("a parent owns one task, child and deadline through sibling visits and drops them on exit", () => {
  const clock = virtualClock()
  const signals: AbortSignal[] = []
  const app = f
    .actor(session, {
      clock,
      tasks: {
        token: (_, { signal }) => {
          signals.push(signal)
          return new Promise<void>(() => {})
        },
      },
    })
    .start()
  app.send("open")
  const lamp = app.children.lamp!
  lamp.send("toggle")
  clock.advance(20)
  app.send("next")
  expect(app.children.lamp).toBe(lamp)
  expect(lamp.get()).toEqual({ _tag: "on" })
  expect(signals).toHaveLength(1)
  expect(clock.pending).toBe(1)
  clock.advance(80)
  expect(app.get()).toEqual({ _tag: "expired" })
  expect(signals[0]?.aborted).toBe(true)
  expect(lamp.send("toggle")).toEqual({ _tag: "stale" })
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
  expect(simulate(session, sim.trace).get()).toEqual({ _tag: "ended" })
})

const book = f.machine("closed", {
  closed: { resume: f.history("open"), reset: "open" },
  open: f.nest("cover", {
    cover: { read: "reading" },
    reading: f.nest("page", {
      page: f.state<{ page: number }>()({ turn: "page" }),
    })(),
  })({ close: "closed" }),
})

test("deep history belongs to the plain state and preserves the exact leaf and fields", () => {
  const first = book.next.resume()
  expect(first.state._tag).toBe("open.cover")
  const closed = book.next.reset().next.read({ page: 5 }).next.close()
  expect(closed.state._history?.open).toEqual({ _tag: "open.reading.page", page: 5 })
  const restored = closed.next.resume()
  expect(restored.state._tag).toBe("open.reading.page")
  expect(closed.next.reset().state._tag).toBe("open.cover")
  expect(book.step(closed.state, "resume").state).toEqual(restored.state)
  expect(book.next.resume().state).toEqual({ _tag: "open.cover" })
  expect(
    replay(book, ["resume", { _tag: "read", page: 5 }, "close", "resume"]).at(-1)?.step,
  ).toMatchObject({ state: restored.state })
})

test("parent requests use the entry fields once and route their result from the latest sibling", () => {
  const doc = f.state<{ id: string }>()
  const model = f.machine("closed", {
    closed: { open: "editor" },
    editor: f.nest("writing", {
      writing: doc({ preview: f.to("preview", ({ id }) => ({ id })) }),
      preview: doc({}),
    })({
      lookup: f.task({ input: "id", done: "ready", fail: "closed" }),
    }),
    ready: f.state<{ title: string }>()({}),
  })
  const sim = simulate(model)
  sim.send({ _tag: "open", id: "42" })
  const lookup = sim.job("lookup")
  expectTypeOf(lookup.input).toEqualTypeOf<string>()
  expect(lookup.input).toBe("42")
  sim.send("preview")
  expect(lookup.resolve({ title: "Note" })).toBe(true)
  expect(sim.get()).toEqual({ _tag: "ready", title: "Note" })
})

test("history and a partially completed join round-trip through the tree codec", async () => {
  const model = f.machine("active", {
    active: f.nest("first", {
      first: { next: "second" },
      second: {},
      ready: {},
    })({ join: f.join({ left: [dialog, "on"], right: [dialog, "on"] }, "ready"), close: "closed" }),
    closed: { resume: f.history("active") },
  })
  const position = v.union([
    v.literal("active.first"),
    v.literal("active.second"),
    v.literal("active.ready"),
  ])
  const side = {
    state: v.union([
      v.strictObject({ _tag: v.literal("on") }),
      v.strictObject({ _tag: v.literal("off") }),
    ]),
  }
  const store = persist.tree(model, {
    state: v.strictObject({
      _tag: v.union([position, v.literal("closed")]),
      _history: v.exactOptional(
        v.strictObject({ active: v.exactOptional(v.strictObject({ _tag: position })) }),
      ),
    }),
    children: { left: side, right: side },
  })
  const app = f.actor(model).start()
  app.send("next")
  app.send("close")
  app.send("resume")
  app.children.left!.send("toggle")
  const saved = await store.save(app)
  if (saved._tag !== "ok") throw Error(saved._tag)
  app.stop()
  const restored = await store.restore(saved.value)
  if (restored._tag !== "ok") throw Error(restored._tag)
  const next = f.actor(model, { restore: restored.value }).start()
  expect(next.get()).toEqual({ _tag: "active.second", _history: { active: { _tag: "active.second" } } })
  expect(next.children.left).toBeUndefined()
  next.children.right!.send("toggle")
  expect(next.get()._tag).toBe("active.ready")
  expect((await store.save(next))._tag).toBe("ok")
  next.stop()
  const wrong = saved.value.replace("active.second", "active.typo")
  expect((await store.restore(wrong))._tag).toBe("invalid")
})

test("a one-leaf group owns work across re-entry while leaf actions expire", () => {
  const model = f.machine("inside", {
    inside: f.nest("edit", { edit: { reset: "edit" } })({
      timer: f.after(100, "outside"),
      lamp: f.child(dialog),
    }),
    outside: {},
  })
  const clock = virtualClock()
  const app = f.actor(model, { clock }).start()
  const lamp = app.children.lamp!
  lamp.send("toggle")
  const reset = app.at("inside.edit")!.reset
  clock.advance(60)
  reset()
  expect(reset()).toEqual({ _tag: "stale" })
  expect(app.children.lamp).toBe(lamp)
  clock.advance(40)
  expect(app.get()).toEqual({ _tag: "outside" })
  expect(lamp.send("toggle")).toEqual({ _tag: "stale" })
  app.stop()
})

test("history restores schema outputs without reapplying the input transform", () => {
  const model = f.machine("active", {
    active: f.nest("home", {
      home: { open: "article" },
      article: f.schema(
        v.pipe(
          v.object({ raw: v.string() }),
          v.transform(({ raw }) => ({ id: Number(raw) })),
        ),
      )({}),
    })({ close: "closed" }),
    closed: { resume: f.history("active") },
  })
  const closed = model.next.open({ raw: "12" }).next.close()
  expect(closed.next.resume().state).toMatchObject({ _tag: "active.article", id: 12 })
})

test("a strict destination receives domain fields without a previous group's history", () => {
  const model = f.machine("open", {
    open: f.nest("edit", { edit: { close: "closed" } })(),
    closed: f.nest("waiting", { waiting: {} })({
      deadline: f.after(10, "idle"),
      save: f.to("idle", ({ _tag, ...fields }) => fields),
      flush: f.after(
        20,
        f.to("idle", ({ _tag, ...fields }) => fields),
      ),
    }),
    idle: f.schema(v.strictObject({}))({ resume: f.history("open") }),
  })
  const { next } = model.next.close()
  const idle = next["deadline.after"]()
  expect(idle.state).toEqual({ _tag: "idle", _history: { open: { _tag: "open.edit" } } })
  expect(next.save().state).toEqual(idle.state)
  expect(next["flush.after"]().state).toEqual(idle.state)
  expect(idle.next.resume().state._tag).toBe("open.edit")
})

test("shadowed history handlers never reserve or replace domain fields", () => {
  const pages = f.machine("other", {
    outer: f.nest("a", { a: { resume: "closed", unknown: "closed" } })({
      resume: f.history("other"),
      unknown: f.history("missing"),
    }),
    other: f.nest("x", {
      x: f.state<{ _history?: number }>()({ leave: "closed", tick: f.stay((s) => s) }),
    })(),
    closed: {},
  })
  const state = { _tag: "other.x", _history: 42 } as const
  expect(pages.step(state, "tick").state).toEqual(state)
  expect(pages.step(state, "leave").state).toEqual({ _tag: "closed" })
})

test("malformed nested handlers identify the failing row", () => {
  // @ts-expect-error a null branch is invalid JavaScript input
  expect(() => f.machine("active", { active: f.nest("x", { x: { go: null } })() })).toThrow(
    "Missing mapper at active.x.go",
  )
})

test("nested work leaves the inner scope independently and rekeys on sibling input changes", () => {
  const page = f.machine("closed", {
    closed: { open: "account" },
    account: f.nest("details", {
      details: f.nest("info", {
        info: f.state<{ team: string }>()({ back: "home" }),
      })({ detail: f.task({ done: "closed", fail: "closed" }) }),
      home: f.state<{ team: string }>()({ edit: "details" }),
    })({ close: "closed", profile: f.task({ input: "team", done: "closed", fail: "closed" }) }),
  })
  const profiles: [string, AbortSignal][] = []
  const details: AbortSignal[] = []
  const app = f
    .actor(page, {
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
    .start()
  app.send({ _tag: "open", team: "A" })
  app.send({ _tag: "back", team: "A" })
  expect(details[0]?.aborted).toBe(true)
  expect(profiles).toHaveLength(1)
  expect(profiles[0]?.[1].aborted).toBe(false)
  app.send({ _tag: "edit", team: "B" })
  expect(profiles.map(([team, signal]) => [team, signal.aborted])).toEqual([
    ["A", true],
    ["B", false],
  ])
  app.send("close")
  expect(details[1]?.aborted).toBe(true)
  expect(profiles[1]?.[1].aborted).toBe(true)
  app.stop()
})
