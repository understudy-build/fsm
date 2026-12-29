import { expect, test } from "vitest"

import { editor } from "../examples/editor.js"
import { socket } from "../examples/socket.js"
import { child, type ChildOf, join } from "../src/compose.js"
import * as f from "../src/index.js"
import { explore, simulate, virtualClock } from "../src/verify.js"

const workspace = f.machine("open", {
  open: { document: child(editor), close: "closed" },
  closed: { reopen: "open" },
})

test("live descendants inherit the clock and release all service bindings on exit", () => {
  const text: string[] = []
  const clock = virtualClock()
  const app = f.actor(workspace, {
    clock,
    children: {
      document: {
        children: {
          draft: {
            tasks: {
              save: async (current) => {
                text.push(current)
              },
            },
          },
        },
      },
    },
  })
  const draft = app.children.document!.children.draft!
  draft.attempt("edit", { draft: "first" })
  clock.advance(1500)
  expect(text).toEqual(["first"])
  app.attempt("close")
  expect(draft.attempt("edit", { draft: "late" })).toEqual({ status: "stale" })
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
            events: [{ type: "edit", data: { draft: "x" } }],
            tasks: { save: [{ value: undefined }, { error: "offline" }] },
          },
        },
      },
    },
    invariants: {
      saved: ({ children }) => children.document?.children.draft?.get().state !== "failed",
    },
  })
  expect(report.status).toBe("broken")
  if (report.status !== "broken") throw Error("missing counterexample")
  expect(report.trace).toHaveLength(3)
  const replay = simulate(workspace, report.trace)
  expect(replay.children.document?.children.draft?.get().state).toBe("failed")
  expect(replay.now).toBe(1500)
})

test("old descendant commands cannot target a replacement child", () => {
  const sim = simulate(workspace)
  const first = sim.children.document!.children.draft!
  first.send("edit", { draft: "x" })
  sim.advance(1500)
  const save = first.job("save")
  sim.send("close")
  sim.send("reopen")
  expect(save.resolve()).toBe(false)
  expect(() => first.send("edit", { draft: "other" })).toThrow("Inactive child")
  expect(() => simulate(workspace, [...sim.trace, sim.trace[0]!])).toThrow("No active child")
  expect(sim.children.document?.children.draft?.get()).toEqual({ state: "idle" })
})

test("exploration cuts a shared clock between tied child deadlines", () => {
  const timer = f.machine("waiting", { waiting: { timeout: f.after(5, "late") }, late: {} })
  const both = f.machine("watching", { watching: { a: child(timer), b: child(timer) } })
  const samples = { events: [], tasks: {} }
  const result = explore(both, {
    ...samples,
    children: { a: samples, b: samples },
    invariants: {
      together: ({ children }) => children.a?.get().state === children.b?.get().state,
    },
  })
  if (result.status !== "broken") throw Error("missed interleaving")
  const app = simulate(both, result.trace)
  expect(app.children.a?.get().state).toBe("late")
  expect(app.children.b?.get().state).toBe("waiting")
  app.advance(0)
  expect(app.children.b?.get().state).toBe("late")
})

test.each(["reader", "writer"] as const)(
  "the join accepts %s first and resets on cancellation",
  (first) => {
    const app = f.actor(socket)
    const other = first === "reader" ? "writer" : "reader"
    const finish = app.children[first]!.view.send.finish!
    const late = app.children[other]!.view.send.finish!
    finish({ bytes: 5 })
    expect(app.children[first]).toBeUndefined()
    expect(app.get().state).toBe("connected")
    app.attempt("cancel")
    app.attempt("retry")
    expect(late({ bytes: 42 })).toEqual({ status: "stale" })
    app.children[other]!.view.send.finish!({ bytes: 1 })
    expect(app.get().state).toBe("connected")
    app.children[first]!.view.send.finish!({ bytes: 3 })
    expect(app.get()).toEqual({
      state: "released",
      data: { [first]: { bytes: 3 }, [other]: { bytes: 1 } },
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
    loading: { ready: join({ a: [job, "loaded"], b: [job, "loaded"] }, "ready") },
    ready: {},
  })
  const samples = { events: [], tasks: { load: [{ value: undefined }] } } as const
  const result = explore(screen, {
    events: [],
    tasks: {},
    children: { a: samples, b: samples },
    invariants: { waiting: ({ get }) => get().state === "loading" },
  })
  if (result.status !== "broken") throw Error("join never finished")
  expect(result.trace).toHaveLength(2)
  expect(simulate(screen, result.trace).get()).toEqual({
    state: "ready",
    data: { a: undefined, b: undefined },
  })
})

test("explore pauses a grandchild, which restarts its work on resume in the same visit", () => {
  const job = f.machine("idle", {
    idle: { run: "busy" },
    busy: { load: f.task({ done: "over", fail: "over" }) },
    over: {},
  })
  const page = f.machine("here", { here: { job: child(job) } })
  const root = f.machine("view", { view: { page: child(page) } })
  const first = simulate(root)
  first.children.page!.children.job!.send("run")
  const firstId = first.children.page!.children.job!.job("load").id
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
      // Serial ids tell the task that a resume started from the first one.
      firstAttempt: ({ children }) =>
        !children.page?.children.job?.pending.some(({ id }) => id > firstId),
    },
  })
  if (result.status !== "broken") throw Error("missing restart")
  expect(result.trace.map(({ kind }) => kind)).toEqual(["child", "pause", "resume"])
  const app = simulate(root, result.trace)
  expect(app.children.page?.children.job?.get().state).toBe("busy")
  expect(app.children.page?.children.job?.pending).toHaveLength(1)
  expect(app.children.page?.children.job?.steps).toHaveLength(1)
  app.stop()
})

test("a nested child exposes its declared grandchildren only while it owns them", () => {
  const panel = f.machine("here", { here: { close: "away", document: child(editor) }, away: {} })
  const app = f.actor(panel, {
    clock: virtualClock(),
    children: { document: { children: { draft: { tasks: { save: async () => {} } } } } },
  })
  const handle: ChildOf<typeof editor> = app.children.document!
  const draft = handle.children.draft!
  draft.view.send.edit!({ draft: "hello" })
  expect(draft.get()).toEqual({ state: "editing", data: { draft: "hello" } })
  app.attempt("close")
  expect(handle.children.draft).toBeUndefined()
  expect(draft.attempt("edit", { draft: "late" })).toEqual({ status: "stale" })
  app.stop()
})
