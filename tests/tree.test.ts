import { socket } from "../examples/socket.js"
import { expect, test } from "vitest"
import * as f from "../src/index.js"
import { explore, simulate, virtualClock } from "../src/verify.js"
import { editor } from "../examples/editor.js"

const workspace = f.machine("open", {
  open: { document: f.child(editor), close: "closed" },
  closed: { reopen: "open" },
})

test("live descendants inherit the clock and release all service bindings on exit", () => {
  const text: string[] = []
  const clock = virtualClock()
  const app = f
    .actor(workspace, {
      clock,
      children: {
        document: {
          children: {
            draft: {
              tasks: {
                save: async ({ current }) => {
                  text.push(current)
                },
              },
            },
          },
        },
      },
    })
    .start()
  const draft = app.children.document!.children.draft!
  draft.attempt({ _tag: "edit", draft: "first" })
  clock.advance(1500)
  expect(text).toEqual(["first"])
  app.attempt("close")
  expect(draft.attempt({ _tag: "edit", draft: "late" })).toEqual({ _tag: "stale" })
  app.stop()
})

test("explore finds a grandchild failure through an edit, a timer and a settlement", () => {
  const report = explore(workspace, {
    events: [],
    tasks: {},
    children: {
      document: {
        events: [],
        tasks: {},
        children: {
          draft: {
            events: [{ _tag: "edit", draft: "x" }],
            tasks: { save: [{ value: undefined }, { error: "offline" }] },
          },
        },
      },
    },
    invariants: { saved: ({ children }) => children.document?.children.draft?.get()._tag !== "failed" },
  })
  expect(report._tag).toBe("broken")
  if (report._tag !== "broken") throw Error("missing counterexample")
  expect(report.trace).toHaveLength(3)
  const replay = simulate(workspace, report.trace)
  expect(replay.children.document?.children.draft?.get()._tag).toBe("failed")
  expect(replay.now).toBe(1500)
})

test("old descendant commands cannot target a replacement child", () => {
  const sim = simulate(workspace)
  const first = sim.children.document!.children.draft!
  first.send({ _tag: "edit", draft: "x" })
  sim.advance(1500)
  const save = first.job("save")
  sim.send("close")
  sim.send("reopen")
  expect(save.resolve()).toBe(false)
  expect(() => first.send({ _tag: "edit", draft: "other" })).toThrow("Inactive child")
  expect(() => simulate(workspace, [...sim.trace, sim.trace[0]!])).toThrow("No active child")
  expect(sim.children.document?.children.draft?.get()).toEqual({ _tag: "idle" })
})

test("exploration cuts a shared clock between tied child deadlines", () => {
  const timer = f.machine("waiting", { waiting: { timeout: f.after(5, "late") }, late: {} })
  const both = f.machine("watching", { watching: { a: f.child(timer), b: f.child(timer) } })
  const samples = { events: [], tasks: {} }
  const result = explore(both, {
    ...samples,
    children: { a: samples, b: samples },
    invariants: {
      together: ({ children }) => children.a?.get()._tag === children.b?.get()._tag,
    },
  })
  if (result._tag !== "broken") throw Error("missed interleaving")
  const app = simulate(both, result.trace)
  expect(app.children.a?.get()._tag).toBe("late")
  expect(app.children.b?.get()._tag).toBe("waiting")
  app.advance(0)
  expect(app.children.b?.get()._tag).toBe("late")
})

test.each(["reader", "writer"] as const)(
  "the join accepts %s first and resets on cancellation",
  (first) => {
    const app = f.actor(socket).start()
    const other = first === "reader" ? "writer" : "reader"
    const finish = app.children[first]!.at("open")!.finish
    const late = app.children[other]!.at("open")!.finish
    finish({ bytes: 5 })
    expect(app.children[first]).toBeUndefined()
    expect(app.get()._tag).toBe("connected")
    app.attempt("cancel")
    app.attempt("retry")
    expect(late({ bytes: 42 })).toEqual({ _tag: "stale" })
    app.children[other]!.at("open")!.finish({ bytes: 1 })
    expect(app.get()._tag).toBe("connected")
    app.children[first]!.at("open")!.finish({ bytes: 3 })
    expect(app.get()).toEqual({
      _tag: "released",
      [first]: { _tag: "closed", bytes: 3 },
      [other]: { _tag: "closed", bytes: 1 },
    })
    expect(app.children[other]).toBeUndefined()
    app.stop()
  },
)

test("exploration schedules both joined tasks by child even with identical service names", () => {
  const job = f.machine("busy", {
    busy: { load: f.task({ done: "loaded", fail: "busy" }) },
    loaded: {},
  })
  const screen = f.machine("loading", {
    loading: { ready: f.join({ a: [job, "loaded"], b: [job, "loaded"] }, "ready") },
    ready: {},
  })
  const samples = { events: [], tasks: { load: [{ value: undefined }] } } as const
  const result = explore(screen, {
    events: [],
    tasks: {},
    children: { a: samples, b: samples },
    invariants: { waiting: ({ get }) => get()._tag === "loading" },
  })
  if (result._tag !== "broken") throw Error("join never finished")
  expect(result.trace).toHaveLength(2)
  expect(simulate(screen, result.trace).get()).toEqual({ _tag: "ready" })
})

test("explore replays a paused grandchild with fresh work and preserves its latest state", () => {
  const job = f.machine("idle", {
    idle: { run: "busy" },
    busy: { load: f.task({ done: "idle", fail: "idle" }) },
  })
  const page = f.machine("here", { here: { job: f.child(job) } })
  const root = f.machine("view", { view: { page: f.child(page) } })
  const result = explore(root, {
    events: [],
    tasks: {},
    lifecycle: ["pause", "resume"],
    children: {
      page: {
        events: [],
        tasks: {},
        children: { job: { events: ["run"], tasks: { load: [{ value: undefined }] } } },
      },
    },
    invariants: {
      firstAttempt: ({ children }) =>
        !children.page?.children.job?.pending.length || children.page.children.job.steps.length > 0,
    },
  })
  if (result._tag !== "broken") throw Error("missing restart")
  expect(result.trace.map(({ kind }) => kind)).toEqual(["child", "pause", "resume"])
  const app = simulate(root, result.trace)
  expect(app.children.page?.children.job?.get()._tag).toBe("busy")
  expect(app.children.page?.children.job?.pending).toHaveLength(1)
  app.stop()
  app.start()
  expect(app.children.page?.children.job?.get()._tag).toBe("idle")
})

test("a nested child exposes its declared grandchildren only while it owns them", () => {
  const panel = f.machine("here", { here: { close: "away", document: f.child(editor) }, away: {} })
  const app = f
    .actor(panel, {
      clock: virtualClock(),
      children: { document: { children: { draft: { tasks: { save: async () => {} } } } } },
    })
    .start()
  const handle: f.ChildOf<typeof editor> = app.children.document!
  const draft = handle.children.draft!
  draft.at("idle")!.edit({ draft: "hello" })
  expect(draft.get()).toEqual({ _tag: "editing", draft: "hello" })
  app.attempt("close")
  expect(handle.children.draft).toBeUndefined()
  expect(draft.attempt({ _tag: "edit", draft: "late" })).toEqual({ _tag: "stale" })
  app.stop()
})
