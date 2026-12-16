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
  app.attempt("open")
  const lamp = app.children.lamp!
  lamp.attempt("toggle")
  clock.advance(20)
  app.attempt("next")
  expect(app.children.lamp).toBe(lamp)
  expect(lamp.get()).toEqual({ _tag: "on" })
  expect(signals).toHaveLength(1)
  expect(clock.pending).toBe(1)
  clock.advance(80)
  expect(app.get()).toEqual({ _tag: "expired" })
  expect(signals[0]?.aborted).toBe(true)
  expect(lamp.attempt("toggle")).toEqual({ _tag: "stale" })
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
      page: f.state<{ page: number }>().pick(["page"])({ turn: "page" }),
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
  const doc = f.state<{ id: string }>().pick(["id"])
  const model = f.machine("closed", {
    closed: { open: "editor" },
    editor: f.nest("writing", {
      writing: doc({ preview: f.to("preview", ({ id }) => ({ id })) }),
      preview: doc({}),
    })({
      lookup: f.task({ input: "id", done: "ready", fail: "closed" }),
    }),
    ready: f.state<{ title: string }>().pick(["title"])({}),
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
  app.attempt("next")
  app.attempt("close")
  app.attempt("resume")
  app.children.left!.attempt("toggle")
  const saved = await store.save(app)
  if (saved._tag !== "ok") throw Error(saved._tag)
  app.stop()
  const restored = await store.restore(saved.value)
  if (restored._tag !== "ok") throw Error(restored._tag)
  const next = f.actor(model, { restore: restored.value }).start()
  expect(restored.value.state).toEqual({ _tag: "active.second" })
  expect(Object.keys(restored.value.state)).toEqual(["_tag"])
  expect(next.get()).toEqual({ _tag: "active.second" })
  expect(Object.keys(next.get())).toEqual(["_tag"])
  expect(next.get()._history).toEqual({ active: { _tag: "active.second" } })
  expect(next.children.left).toBeUndefined()
  next.children.right!.attempt("toggle")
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
  lamp.attempt("toggle")
  const reset = app.at("inside.edit")!.reset
  clock.advance(60)
  reset()
  expect(reset()).toEqual({ _tag: "stale" })
  expect(app.children.lamp).toBe(lamp)
  clock.advance(40)
  expect(app.get()).toEqual({ _tag: "outside" })
  expect(lamp.attempt("toggle")).toEqual({ _tag: "stale" })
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
  expect(idle.state).toEqual({ _tag: "idle" })
  expect(Object.keys(idle.state)).toEqual(["_tag"])
  expect(idle.state._history).toEqual({ open: { _tag: "open.edit" } })
  expect(next.save().state).toEqual(idle.state)
  expect(next.save().state._history).toEqual(idle.state._history)
  expect(next["flush.after"]().state).toEqual(idle.state)
  expect(next["flush.after"]().state._history).toEqual(idle.state._history)
  expect(idle.next.resume().state).toEqual({ _tag: "open.edit" })
  expect(Object.keys(idle.next.resume().state)).toEqual(["_tag"])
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
        info: f.state<{ team: string }>().pick(["team"])({ back: "home" }),
      })({ detail: f.task({ done: "closed", fail: "closed" }) }),
      home: f.state<{ team: string }>().pick(["team"])({ edit: "details" }),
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
  app.attempt({ _tag: "open", team: "A" })
  app.attempt({ _tag: "back", team: "A" })
  expect(details[0]?.aborted).toBe(true)
  expect(profiles).toHaveLength(1)
  expect(profiles[0]?.[1].aborted).toBe(false)
  app.attempt({ _tag: "edit", team: "B" })
  expect(profiles.map(([team, signal]) => [team, signal.aborted])).toEqual([
    ["A", true],
    ["B", false],
  ])
  app.attempt("close")
  expect(details[1]?.aborted).toBe(true)
  expect(profiles[1]?.[1].aborted).toBe(true)
  app.stop()
})

test("history never mutates states in place or leaks _history as an enumerable field", async () => {
  const closed = book.next.reset().next.read({ page: 5 }).next.close()
  expect(closed.state).toEqual({ _tag: "closed" })
  expect(Object.keys(closed.state)).toEqual(["_tag"])
  expect({ ...closed.state }).toEqual({ _tag: "closed" })
  expect(JSON.stringify(closed.state)).toBe('{"_tag":"closed"}')
  expect(Object.getOwnPropertyDescriptor(closed.state, "_history")?.enumerable).toBe(false)

  const frozen = Object.freeze({ _tag: "open.reading.page" as const, page: 7 })
  const leftFrozen = book.step(frozen, "close")
  expect(leftFrozen.state).toEqual({ _tag: "closed" })
  expect(Object.keys(leftFrozen.state)).toEqual(["_tag"])
  expect(leftFrozen.state._history?.open).toEqual({ _tag: "open.reading.page", page: 7 })
  const resumed = book.step(leftFrozen.state, "resume")
  expect(resumed.state).toEqual({ _tag: "open.reading.page", page: 7 })
  expect(Object.keys(resumed.state)).toEqual(["_tag", "page"])
  expect({ ...resumed.state }).toEqual({ _tag: "open.reading.page", page: 7 })

  // Emitted outputs survive history recording on group exit.
  const emitted = f.machine("open", {
    open: f.nest("page", { page: { close: f.to("closed", () => f.emit({}, { _tag: "left" })) } })(),
    closed: { resume: f.history("open") },
  })
  const outputs: string[] = []
  const live = f.actor(emitted, { onOutput: ({ _tag }) => outputs.push(_tag) })
  live.attempt("close")
  expect(outputs).toEqual(["left"])
  expect(live.get()).toEqual({ _tag: "closed" })
  expect(Object.keys(live.get())).toEqual(["_tag"])
  live.stop()

  // Snapshot and tree codecs both round-trip history without leaking enumerable _history.
  const openLeaf = v.variant("_tag", [
    v.strictObject({ _tag: v.literal("open.cover") }),
    v.strictObject({ _tag: v.literal("open.reading.page"), page: v.number() }),
  ])
  const bookHistory = v.exactOptional(v.strictObject({ open: v.exactOptional(openLeaf) }))
  const bookSchema = v.variant("_tag", [
    v.strictObject({ _tag: v.literal("closed"), _history: bookHistory }),
    v.strictObject({ _tag: v.literal("open.cover"), _history: bookHistory }),
    v.strictObject({ _tag: v.literal("open.reading.page"), page: v.number(), _history: bookHistory }),
  ])
  const snap = persist.snapshot(bookSchema)
  const savedSnap = await snap.save(closed.state)
  if (savedSnap._tag !== "ok") throw Error(savedSnap._tag)
  const restoredSnap = await snap.restore(savedSnap.value)
  if (restoredSnap._tag !== "ok") throw Error(restoredSnap._tag)
  const fromSnap = f.actor(book, { initial: restoredSnap.value })
  expect(fromSnap.get()).toEqual({ _tag: "closed" })
  expect(Object.keys(fromSnap.get())).toEqual(["_tag"])
  fromSnap.attempt("resume")
  expect(fromSnap.get()).toEqual({ _tag: "open.reading.page", page: 5 })
  expect(Object.keys(fromSnap.get())).toEqual(["_tag", "page"])
  fromSnap.stop()

  const treeCodec = persist.tree(book, { state: bookSchema })
  const reader = f.actor(book)
  reader.attempt("reset")
  reader.attempt({ _tag: "read", page: 9 })
  reader.attempt("close")
  const savedTree = await treeCodec.save(reader)
  if (savedTree._tag !== "ok") throw Error(savedTree._tag)
  reader.stop()
  const restoredTree = await treeCodec.restore(savedTree.value)
  if (restoredTree._tag !== "ok") throw Error(restoredTree._tag)
  expect(restoredTree.value.state).toEqual({ _tag: "closed" })
  expect(Object.keys(restoredTree.value.state)).toEqual(["_tag"])
  const resumedActor = f.actor(book, { restore: restoredTree.value })
  expect(resumedActor.get()).toEqual({ _tag: "closed" })
  expect(Object.keys(resumedActor.get())).toEqual(["_tag"])
  resumedActor.attempt("resume")
  expect(resumedActor.get()).toEqual({ _tag: "open.reading.page", page: 9 })
  expect(Object.keys(resumedActor.get())).toEqual(["_tag", "page"])
  resumedActor.stop()

  // Verification distinguishes states that differ only in saved history.
  const report = verify(book, {
    events: ["resume", "reset", "close", { _tag: "read", page: 5 }, { _tag: "turn", page: 6 }],
    invariants: {
      underSix: (state) => state._tag !== "open.reading.page" || state.page < 6,
    },
  })
  expect(report).toMatchObject({ _tag: "broken", kind: "state", invariant: "underSix" })
  const full = verify(book, {
    events: ["resume", "reset", "close", { _tag: "read", page: 5 }, { _tag: "turn", page: 5 }],
  })
  expect(full).toMatchObject({ _tag: "checked", uncovered: [] })
  expect(full.states).toBeGreaterThan(3)

  // Forged non-enumerable _history is never legitimized by actor({ initial }) or stay(), and resume ignores it.
  const forged = { _tag: "closed" as const }
  Object.defineProperty(forged, "_history", { value: { open: { _tag: "open.reading.page", page: 9 } } })
  const forgedActor = f.actor(book, { initial: forged })
  expect((await snap.save(forgedActor.get()))._tag).toBe("encodeError")
  // Resume must ignore forged non-enumerable _history and enter the group's initial leaf.
  forgedActor.at("closed")!.resume()
  expect(forgedActor.get()).toEqual({ _tag: "open.cover" })
  forgedActor.stop()

  const stayChart = f.machine("closed", {
    closed: {
      ping: f.stay(() => ({})),
      resume: f.history("open"),
    },
    open: f.nest("a", { a: { next: "b" }, b: {} })({ close: "closed" }),
  })
  const staySnap = persist.snapshot(
    v.variant("_tag", [
      v.strictObject({
        _tag: v.literal("closed"),
        _history: v.optional(
          v.strictObject({
            open: v.optional(v.strictObject({ _tag: v.picklist(["open.a", "open.b"]) })),
          }),
        ),
      }),
      v.strictObject({ _tag: v.literal("open.a") }),
      v.strictObject({ _tag: v.literal("open.b") }),
    ]),
  )
  const forgedStay = { _tag: "closed" as const }
  Object.defineProperty(forgedStay, "_history", { value: { open: { _tag: "open.b" } } })
  const stayedActor = f.actor(stayChart, { initial: forgedStay })
  stayedActor.at("closed")!.ping()
  expect(stayedActor.get()).toEqual({ _tag: "closed" })
  expect(Object.hasOwn(stayedActor.get(), "_history")).toBe(false)
  stayedActor.at("closed")!.resume()
  expect(stayedActor.get()).toEqual({ _tag: "open.a" })
  // Confirm snap.save only succeeds when forged metadata was stripped (not preserved).
  const stayedActor2 = f.actor(stayChart, { initial: forgedStay })
  stayedActor2.at("closed")!.ping()
  const savedAfterStay = await staySnap.save(stayedActor2.get())
  expect(savedAfterStay._tag).toBe("ok")
  if (savedAfterStay._tag === "ok") expect(savedAfterStay.value).not.toContain("_history")
  stayedActor.stop()
  stayedActor2.stop()

  const withGetter = Object.defineProperty({ _tag: "closed" as const }, "extra", {
    enumerable: true,
    get() {
      return 1
    },
  })
  expect((await snap.save(withGetter as never))._tag).toBe("encodeError")
})
