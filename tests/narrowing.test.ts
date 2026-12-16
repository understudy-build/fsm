import { expect, expectTypeOf, test } from "vitest"
import {
  actor,
  child,
  emit,
  group,
  machine,
  nest,
  observe,
  position,
  refuse,
  state,
  stay,
  to,
  when,
  type StateOf,
  type TreeOf,
  type ViewOf,
} from "../src/index.js"
import { player } from "../examples/player.js"
import { checkout } from "../examples/checkout.js"
import { socket } from "../examples/socket.js"

test("GroupCheck.matches narrows single groups soundly and refuses unsound narrowing on union groups", () => {
  const g1 = group({ a: {}, b: {} })
  const g2 = group({ c: {}, d: {} })
  const model = machine("a", { ...g1.states, ...g2.states, e: {} })
  const s = model.initial as StateOf<typeof model>

  if (g1.matches(s)) {
    expectTypeOf(s._tag).toEqualTypeOf<"a" | "b">()
  } else {
    expectTypeOf(s._tag).toEqualTypeOf<"c" | "d" | "e">()
  }

  const pick = (flag: boolean) => (flag ? g1 : g2)
  const dynamicGroup = pick(Math.random() > 0.5)
  if (dynamicGroup.matches(s)) {
    expectTypeOf(s._tag).toEqualTypeOf<"a" | "b" | "c" | "d" | "e">()
    // @ts-expect-error union group must not narrow to g1 tags
    const narrow: "a" | "b" = s._tag
    void narrow
  } else {
    expectTypeOf(s._tag).toEqualTypeOf<"a" | "b" | "c" | "d" | "e">()
    // @ts-expect-error union group else-branch must not exclude g1 or g2 tags
    const onlyE: "e" = s._tag
    void onlyE
  }
  expect(g1.matches({ _tag: "a" })).toBe(true)
  expect(g1.matches({ _tag: "c" })).toBe(false)
})

test("view.is narrows dot-delimited nested group paths and refuses union narrowing", () => {
  const app = actor(player)
  const view = observe(app)
  const initial = view.get()
  expect(initial.is("active")).toBe(false)
  expect(initial.is("paused")).toBe(true)

  app.at("paused")!.play()
  const active = view.get()
  expect(active.is("active")).toBe(true)
  expect(active.is("active.buffering")).toBe(true)

  if (active.is("active")) {
    expectTypeOf(active.state._tag).toEqualTypeOf<
      "active.buffering" | "active.playing" | "active.seeking"
    >()
    active.actions.pause()
  } else {
    expectTypeOf(active.state._tag).toEqualTypeOf<"paused" | "ended" | "failed">()
  }

  const dynamicPath = (Math.random() > 0.5 ? "active" : "paused") as "active" | "paused"
  const check = view.get()
  if (check.is(dynamicPath)) {
    // @ts-expect-error dynamic union path must not narrow
    const narrowed: "paused" = check.state._tag
    void narrowed
  } else {
    // @ts-expect-error dynamic union else-branch must not exclude either arm
    const excluded: "ended" | "failed" = check.state._tag
    void excluded
  }

  // @ts-expect-error unknown nested group path rejected
  check.is("nonexistent")

  // 3-level nested group prefix narrowing
  const deep = machine("closed", {
    closed: { open: "open" },
    open: nest("menu", {
      menu: nest("empty", { empty: { add: "filled" }, filled: {} })(),
    })({ close: "closed" }),
  })
  const deepApp = actor(deep)
  const deepView = observe(deepApp)
  deepApp.at("closed")!.open()
  const v = deepView.get()
  expect(v.is("open")).toBe(true)
  expect(v.is("open.menu")).toBe(true)
  if (v.is("open.menu")) {
    expectTypeOf(v.state._tag).toEqualTypeOf<"open.menu.empty" | "open.menu.filled">()
  }
  app.stop()
  deepApp.stop()
})

test("actor.at requires a single literal state tag", () => {
  const light = machine("off", { off: { on: "on" }, on: { off: "off" } })
  const app = actor(light)
  const tag = (Math.random() > 0.5 ? "off" : "on") as "off" | "on"
  // @ts-expect-error union tag cannot bind visit-scoped actions
  app.at(tag)
  expect(app.at("off")).toBeDefined()
  expect(app.at("on")).toBeUndefined()
  app.stop()
})

test("view.hasChild narrows conditional and keyed children soundly without breaking else branch", () => {
  const toggle = machine("off", { off: { flip: "on" }, on: { flip: "off" } })
  const panel = machine("idle", {
    idle: { enter: to("open", () => ({ show: false, tabs: ["a"] as readonly string[] })) },
    open: state<{ show: boolean; tabs: readonly string[] }>()({
      toggle: stay(({ show, tabs }) => ({ show: !show, tabs })),
      leave: "idle",
      detail: child(toggle, { when: ({ show }) => show }),
      tabs: child(toggle).each("tabs"),
    }),
  })
  const app = actor(panel).start()
  const source = observe(app)

  const v0 = source.get()
  expect(v0.hasChild("detail")).toBe(false)
  expect(v0.hasChild("tabs")).toBe(false)

  app.at("idle")!.enter()
  const v1 = source.get()
  expect(v1.hasChild("detail")).toBe(false)
  expect(v1.hasChild("tabs")).toBe(true)

  app.at("open")!.toggle()
  const v2 = source.get()
  expect(v2.hasChild("detail")).toBe(true)

  if (v2.hasChild("detail")) {
    expectTypeOf(v2.state._tag).toEqualTypeOf<"open">()
    const detail: ViewOf<typeof toggle> = v2.children.detail
    expectTypeOf(detail.state._tag).toEqualTypeOf<"off" | "on">()
    v2.children.detail.actions.flip()
  } else {
    // Else branch must NOT exclude "open" because detail is conditional / may be inactive
    const stillCanBeOpen: "idle" | "open" = v2.state._tag
    expectTypeOf(stillCanBeOpen).toEqualTypeOf<"idle" | "open">()
  }

  if (v2.hasChild("tabs")) {
    expectTypeOf(v2.children.tabs).toEqualTypeOf<ReadonlyMap<string, ViewOf<typeof toggle>>>()
    expect(v2.children.tabs.get("a")?.state._tag).toBe("off")
  }

  const dynChild = (Math.random() > 0.5 ? "detail" : "tabs") as "detail" | "tabs"
  if (v2.hasChild(dynChild)) {
    // @ts-expect-error union child name must not narrow to detail
    const d: ViewOf<typeof toggle> = v2.children.detail
    void d
  }

  // @ts-expect-error unknown child name rejected
  v2.hasChild("missing")
  app.stop()
})

test("position provides non-optional unconditional children and settles parent types on advance", () => {
  const start = position(checkout)
  expectTypeOf(start.state._tag).toEqualTypeOf<"review">()
  // Unconditional child is non-optional on pure tree position
  expectTypeOf(start.children.approval.state._tag).toEqualTypeOf<"asking" | "approved" | "denied">()

  const settled = start.advance("approval", (c) => {
    if (!c.is("asking")) throw Error("expected asking")
    return c.next.approve({ amount: 42 })
  })
  expect(settled._tag).toBe("accepted")
  if (settled._tag !== "accepted") throw Error("expected accepted")
  expectTypeOf(settled.state._tag).toEqualTypeOf<"paid">()
  expectTypeOf(settled.state.amount).toEqualTypeOf<number>()
  expect(settled.state).toEqual({ _tag: "paid", amount: 42 })
  expect(Object.keys(settled.position.children)).toEqual([])
  // Original position is untouched (immutable)
  expect(start.state).toEqual({ _tag: "review" })
  expect(start.children.approval.state).toEqual({ _tag: "asking" })

  const denied = start.advance("approval", (c) => {
    if (!c.is("asking")) throw Error("expected asking")
    return c.next.reject()
  })
  expect(denied._tag).toBe("accepted")
  if (denied._tag !== "accepted") throw Error("expected accepted")
  expectTypeOf(denied.state._tag).toEqualTypeOf<"closed">()
  expect(denied.state).toEqual({ _tag: "closed" })
})

test("position enforces hasChild narrowing for conditional children before advance", () => {
  const toggle = machine("off", { off: { flip: "on" }, on: { flip: "off" } })
  const panel = machine(
    { _tag: "open", show: false },
    {
      open: state<{ show: boolean }>()({
        toggle: stay(({ show }) => ({ show: !show })),
        detail: child(toggle, { when: ({ show }) => show }),
      }),
    },
  )
  const p0 = position(panel)
  expect(p0.hasChild("detail")).toBe(false)
  // @ts-expect-error conditional child must be narrowed via hasChild before advancing
  expect(() => p0.advance("detail", (c) => c)).toThrow(/not active/)

  const p1Step = p0.next.toggle()
  const p1 = p1Step.position
  expect(p1.hasChild("detail")).toBe(true)
  if (!p1.hasChild("detail")) throw Error("expected detail")
  const p2 = p1.advance("detail", (c) => {
    if (!c.is("off")) throw Error("expected off")
    return c.next.flip()
  })
  expect(p2.position.children.detail?.state).toEqual({ _tag: "on" })
  // Original p1 child remains unchanged
  expect(p1.children.detail.state).toEqual({ _tag: "off" })
})

test("position settles join completions, keyed children, and automatic when chains", () => {
  // Join completion
  const s0 = position(socket)
  if (!s0.hasChild("reader")) throw Error("expected reader")
  const s1 = s0.advance("reader", (r) => {
    if (!r.is("open")) throw Error("expected open")
    return r.next.finish({ bytes: 10 })
  })
  expect(s1.state).toEqual({ _tag: "connected" })
  expect(s1.position.hasChild("reader")).toBe(false)
  expect(s1.position.hasChild("writer")).toBe(true)
  if (!s1.position.hasChild("writer")) throw Error("expected writer")
  const s2 = s1.position.advance("writer", (w) => {
    if (!w.is("open")) throw Error("expected open")
    return w.next.finish({ bytes: 20 })
  })
  expect(s2.state).toEqual({
    _tag: "released",
    reader: { _tag: "closed", bytes: 10 },
    writer: { _tag: "closed", bytes: 20 },
  })

  // Keyed child completion
  const match = state(({ points }: { points: number }) => ({ points }))
  const game = machine("live", {
    live: { report: to("final", (_, { points }: { points: number }) => ({ points })) },
    final: match({}),
  })
  type Board = { games: readonly string[]; scores: ReadonlyMap<string, number> }
  const boardModel = machine(
    { _tag: "live", games: ["A", "B"] as readonly string[], scores: new Map<string, number>() },
    {
      live: state<Board>()({
        games: child(game).each("games", {
          done: {
            final: stay(({ games, scores }, { id, value: { points } }) => ({
              games,
              scores: new Map(scores).set(id, points),
            })),
          },
        }),
      }),
    },
  )
  const b0 = position(boardModel)
  expect(b0.children.games.size).toBe(2)
  const b1 = b0.advance("games", {
    key: "B",
    step: (g) => {
      if (!g.is("live")) throw Error("expected live")
      return g.next.report({ points: 9 })
    },
  })
  if (b1._tag !== "accepted") throw Error("expected accepted")
  expect(b1.state.scores).toEqual(new Map([["B", 9]]))
  expect(b1.position.children.games.has("B")).toBe(false)
  expect(b1.position.children.games.has("A")).toBe(true)
  const missing = b1.position.advance("games", { key: "B", step: (g) => g })
  expect(missing).toEqual({ _tag: "missing" })

  // Child completion triggering an automatic when chain + outputs
  const inner = machine("wait", {
    wait: { ok: to("done", () => emit({}, { _tag: "innerDone" })) },
    done: {},
  })
  const outer = machine("running", {
    running: { job: child(inner, { done: { done: "checking" } }) },
    checking: {
      auto: when(
        () => true,
        to("finished", () => emit({}, { _tag: "outerDone" })),
      ),
    },
    finished: {},
  })
  const o0 = position(outer)
  const o1 = o0.advance("job", (j) => {
    if (!j.is("wait")) throw Error("expected wait")
    return j.next.ok()
  })
  expectTypeOf(o1.state._tag).toEqualTypeOf<"checking" | "finished">()
  expect(o1.state).toEqual({ _tag: "finished" })
  expect(o1.outputs).toEqual([{ _tag: "innerDone" }, { _tag: "outerDone" }])
})

test("live boundary enforces state-scoped view.send and visit-bound actor.at", () => {
  const door = machine("closed", {
    closed: { open: "opened" },
    opened: { close: "closed", lock: "locked" },
    locked: { unlock: "closed" },
  })
  const app = actor(door)
  // @ts-expect-error untyped machine-wide send is removed from Actor
  void app.send

  const source = observe(app)
  const v0 = source.get()
  if (Math.random() < 0) {
    // @ts-expect-error close is unavailable before narrowing to opened
    v0.send.close()
    // @ts-expect-error actions requires narrowing or optional call for unavailable events
    v0.actions.close()
  }

  if (v0.is("closed")) {
    // @ts-expect-error close is not on closed.send
    void v0.send.close
    if (Math.random() < 0) {
      // @ts-expect-error lock is optional never on closed.actions
      v0.actions.lock()
    }
    const step = v0.send.open()
    expect(step).toEqual({ _tag: "accepted", kind: "enter", state: { _tag: "opened" }, outputs: [] })
  }

  const v1 = source.get()
  if (v1.is("opened")) {
    expect(v1.send.lock()).toEqual({
      _tag: "accepted",
      kind: "enter",
      state: { _tag: "locked" },
      outputs: [],
    })
    // Visit-bound: stale send from the old opened visit cannot fire again
    expect(v1.send.close()).toEqual({ _tag: "stale" })
  }
  expect(app.get()).toEqual({ _tag: "locked" })
  // Explicit dynamic attempt returns ignored when out of state
  expect(app.attempt("open")).toEqual({ _tag: "ignored" })
  app.stop()
})

test("position settles stay/group completions once, keeps sibling completions, tracks group exits, and preserves outputs", () => {
  // 1. Single child completing via stay() settles once and marks child optional in type.
  const upload = machine("idle", { idle: { send: "done" }, done: {} })
  const stayParent = machine(
    { _tag: "active", count: 0 },
    {
      active: state<{ count: number }>()({
        transfer: child(upload, { done: { done: stay(({ count }) => ({ count: count + 1 })) } }),
      }),
    },
  )
  const p0 = position(stayParent)
  expect(Object.keys(p0)).not.toContain("completed")
  expect(Object.keys(p0)).not.toContain("completedMaps")
  expect(p0.hasChild("transfer")).toBe(true)
  if (!p0.hasChild("transfer")) throw Error("expected transfer")
  const p1 = p0.advance("transfer", (c) => {
    if (!c.is("idle")) throw Error("expected idle")
    return c.next.send()
  })
  expect(p1.state).toEqual({ _tag: "active", count: 1 })
  expect(p1.position.hasChild("transfer")).toBe(false)

  // 2. Group-kept child completing to a sibling state settles once.
  const g = group({ a: {}, b: {} }, { inner: child(upload, { done: { done: "b" } }) })
  const grouped = machine("a", { ...g.states })
  const gp0 = position(grouped)
  if (!gp0.hasChild("inner")) throw Error("expected inner")
  const gp1 = gp0.advance("inner", (c) => {
    if (!c.is("idle")) throw Error("expected idle")
    return c.next.send()
  })
  expect(gp1.state).toEqual({ _tag: "b" })
  expect(gp1.position.hasChild("inner")).toBe(false)

  // 3. Two initially-complete keyed children both increment parent counter (matching actor) and separate 1 vs "1".
  const alreadyDone = machine("done", { done: {} })
  const keyedParent = machine(
    { _tag: "open", ids: [1, "1"] as readonly (string | number)[], count: 0 },
    {
      open: state<{ ids: readonly (string | number)[]; count: number }>()({
        items: child(alreadyDone).each("ids", {
          done: { done: stay(({ ids, count }) => ({ ids, count: count + 1 })) },
        }),
      }),
    },
  )
  const kp = position(keyedParent)
  expect(kp.state.count).toBe(2)
  const ka = actor(keyedParent).start()
  expect(ka.get().count).toBe(2)
  ka.stop()

  // 4. Automatic bounce out of a group and back in resets the shared child and preserves child startup outputs.
  const toggle = machine("off", { off: { on: "on" }, on: { off: "off" } })
  const shared = group({ a: { bounce: "mid" }, b: {} }, { sub: child(toggle) })
  const bouncer = machine("a", {
    ...shared.states,
    mid: { back: when(() => true, "b") },
  })
  const bp0 = position(bouncer)
  const bp1 = bp0.advance("sub", (c) => {
    if (!c.is("off")) throw Error("expected off")
    return c.next.on()
  })
  expect(bp1.position.children.sub.state._tag).toBe("on")
  const bp2 = bp1.position.next.bounce()
  expect(bp2.position.state._tag).toBe("b")
  if (!bp2.position.is("b")) throw Error("expected b")
  expect(bp2.position.children.sub.state._tag).toBe("off")

  // Child startup outputs from automatic startup transitions are preserved when entering a subtree.
  const emitterChild = machine("boot", {
    boot: {
      auto: when(
        () => true,
        to("ready", () => emit({}, { _tag: "childBooted" })),
      ),
    },
    ready: {},
  })
  const parentOfEmitter = machine("idle", {
    idle: { open: "open" },
    open: { sub: child(emitterChild) },
  })
  const ep = position(parentOfEmitter).next.open()
  expect(ep.outputs).toEqual([{ _tag: "childBooted" }])
})

test("position startup and flat dotted-tag narrowing stay type-sound", () => {
  // Object initial state keeps narrow tag.
  const counter = machine(
    { _tag: "open", count: 0 },
    {
      open: state<{ count: number }>()({ close: "closed" }),
      closed: {},
    },
  )
  const c0 = position(counter)
  expectTypeOf(c0.state._tag).toEqualTypeOf<"open">()

  // Automatic startup widens initial tag.
  const autoStart = machine("start", {
    start: { go: when(() => true, "done"), onlyStart: "done" },
    done: {},
  })
  const a0 = position(autoStart)
  expect(a0.state._tag).toBe("done")
  expectTypeOf(a0.state._tag).toEqualTypeOf<"start" | "done">()
  // @ts-expect-error onlyStart is not available because startup may already settle to done
  void a0.next.onlyStart

  // Immediately complete child widens startup and next transition tags.
  const doneChild = machine("done", { done: {} })
  const immediate = machine("waiting", {
    waiting: {
      sub: child(doneChild, { done: { done: "ready" } }),
      onlyWaiting: "ready",
    },
    ready: {},
  })
  const i0 = position(immediate)
  expect(i0.state._tag).toBe("ready")
  expectTypeOf(i0.state._tag).toEqualTypeOf<"waiting" | "ready">()
  // @ts-expect-error onlyWaiting is unavailable because sub completes immediately
  void i0.next.onlyWaiting

  // Flat machine with both "a" and "a.b" narrows is("a") to "a" | "a.b".
  const dotted = machine("a.b", {
    a: state<{ onlyA: number }>().pick(["onlyA"])({}),
    "a.b": { go: "c" },
    c: {},
  })
  const dp = position(dotted) as TreeOf<typeof dotted>
  if (dp.is("a")) {
    expectTypeOf(dp.state._tag).toEqualTypeOf<"a" | "a.b">()
    // @ts-expect-error onlyA does not exist on "a.b"
    void dp.state.onlyA
  }
  const dApp = actor(dotted)
  const dView = observe(dApp).get()
  if (dView.is("a")) {
    expectTypeOf(dView.state._tag).toEqualTypeOf<"a" | "a.b">()
    // @ts-expect-error onlyA does not exist on "a.b"
    void dView.state.onlyA
  }
  dApp.stop()
})

test("position() matches actor() on cancelled keyed completions, terminal child descendants, outputs, refusals, and advance()", () => {
  // Cancelled keyed completion when an earlier completion removes another key via stay().
  const instantDone = machine("done", { done: {} })
  const pruneKeyed = machine(
    { _tag: "open", ids: ["a", "b"] as readonly string[], seen: "" },
    {
      open: state<{ ids: readonly string[]; seen: string }>()({
        items: child(instantDone).each("ids", {
          done: {
            done: stay((s, { id }) => ({
              ids: [],
              seen: s.seen + id,
            })),
          },
        }),
      }),
    },
  )
  const pkActor = actor(pruneKeyed).start()
  const pkPos = position(pruneKeyed)
  expect(pkPos.state).toEqual(pkActor.get())
  expect(pkPos.state.seen).toBe("a")
  pkActor.stop()

  // Terminal child with immediately completing grandchild closes before starting grandchild.
  const grandchild = machine("end", { end: {} })
  const midChild = machine("ready", {
    ready: { gc: child(grandchild, { done: { end: "other" } }) },
    other: {},
  })
  const outer = machine("waiting", {
    waiting: { sub: child(midChild, { done: { ready: "finished" } }) },
    finished: {},
  })
  const oActor = actor(outer).start()
  const oPos = position(outer)
  expect(oActor.get()._tag).toBe("finished")
  expect(oPos.state._tag).toBe("finished")
  oActor.stop()

  // Startup outputs from newly activated children appear in ToTreeStep outputs type.
  const noisyChild = machine("boot", {
    boot: {
      auto: when(
        () => true,
        to("live", () => emit({}, { _tag: "childBooted" })),
      ),
    },
    live: {},
  })
  const noisyParent = machine("idle", {
    idle: { start: "running" },
    running: { sub: child(noisyChild) },
  })
  const npStep = position(noisyParent).next.start()
  expect(npStep.outputs).toEqual([{ _tag: "childBooted" }])
  // @ts-expect-error child startup outputs must not narrow to readonly never[]
  const _neverOutputs: readonly never[] = npStep.outputs
  void _neverOutputs

  // Refusing done handler and optional when predicate make child slot optional in position().
  const refusingParent = machine("waiting", {
    waiting: {
      sub: child(instantDone, { done: { done: to("done", () => refuse("blocked")) } }),
    },
    done: {},
  })
  const rp = position(refusingParent)
  expect(rp.state._tag).toBe("waiting")
  if (rp.is("waiting")) {
    expect(rp.children.sub).toBeUndefined()
    expectTypeOf(rp.children.sub).toEqualTypeOf<TreeOf<typeof instantDone> | undefined>()
  }

  const optLeaf = machine("a", { a: {} })
  const maybeWhen: { when?: () => boolean } = { when: () => false }
  const optChildParent = machine("waiting", {
    waiting: { sub: child(optLeaf, maybeWhen) },
  })
  const op = position(optChildParent)
  expect(op.children.sub).toBeUndefined()
  expectTypeOf(op.children.sub).toEqualTypeOf<TreeOf<typeof optLeaf> | undefined>()
  void (() => {
    // @ts-expect-error optional when makes sub possibly undefined
    return op.children.sub.state
  })

  // advance() derives next parent state from position.state, not a mismatched state field.
  const stepChild = machine("a", { a: { finish: "done" }, done: {} })
  const advParent = machine("waiting", {
    waiting: { sub: child(stepChild, { done: { done: "finished" } }) },
    finished: {},
  })
  const ap0 = position(advParent)
  if (ap0.is("waiting")) {
    const onlyStay = ap0.advance("sub", (c) => {
      if (!c.is("a")) throw Error("expected a")
      return { ...c.next.finish(), position: c }
    })
    expect(onlyStay.state._tag).toBe("waiting")
    expectTypeOf(onlyStay.state._tag).toEqualTypeOf<"waiting">()
  }

  // 101 independently completing keyed children settle cleanly in position() just like actor().
  const manyIds = Array.from({ length: 101 }, (_, i) => `k${i}`)
  const manyKeyed = machine(
    { _tag: "open", ids: manyIds as readonly string[], count: 0 },
    {
      open: state<{ ids: readonly string[]; count: number }>()({
        items: child(instantDone).each("ids", {
          done: { done: stay((s) => ({ ids: s.ids, count: s.count + 1 })) },
        }),
      }),
    },
  )
  const mkActor = actor(manyKeyed).start()
  const mkPos = position(manyKeyed)
  expect(mkActor.get().count).toBe(101)
  expect(mkPos.state.count).toBe(101)
  mkActor.stop()
})
