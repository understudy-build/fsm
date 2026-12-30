import * as v from "valibot"
import { expect, test } from "vitest"

import { child, group, join } from "../src/compose.js"
import * as f from "../src/index.js"
import * as persist from "../src/persist.js"
import { virtualClock } from "../src/verify.js"
import { emit, when } from "../src/workflow.js"
import { at } from "./record.js"

const side = f.machine("open", {
  open: { finish: "closed", delay: f.after(1, "closed") },
  closed: {},
})
const pair = join({ reader: [side, "closed"], writer: [side, "closed"] }, "released")
const grouped = f.machine("connected", {
  linked: group(
    { connected: {}, released: f.on(f.discard, { back: "connected" }) },
    { io: pair, leave: "away" },
  ),
  away: { retry: "connected" },
})
test("a persister reports each commit that a failed child keeps from being saved, then recovers", () => {
  const leaf = f.machine("open", { open: { finish: "closed" }, closed: {} })
  const flow = f.machine(
    { state: "on", data: 0 },
    {
      on: f.on(f.schema(v.number()), {
        leaf: child(leaf, {
          done: {
            closed: f.to("off", () => {
              throw new Error("mapper")
            }),
          },
        }),
        count: f.stay((n) => n + 1),
        leave: f.to("off", () => {}),
      }),
      off: { back: f.to("on", () => 0) },
    },
  )
  const entries = new Map<string, string>()
  const failures: unknown[] = []
  const kv = persist.persister(
    {
      getItem: (key) => entries.get(key) ?? null,
      setItem: (key, value) => void entries.set(key, value),
      removeItem: (key) => void entries.delete(key),
    },
    persist.tree(flow),
    { onError: (failure) => failures.push(failure) },
  )
  const lost = {
    status: "invalid",
    issues: [{ message: "Parent did not accept child completion", path: ["children", "leaf"] }],
  }
  const app = f.actor(flow, { onError: () => {} })
  kv.attach(app, "flow")
  app.attempt("count")
  const before = entries.get("flow")
  expect(failures).toEqual([])

  app.children.leaf!.attempt("finish")
  expect(failures).toEqual([lost])
  app.attempt("count")
  expect(failures).toEqual([lost, lost])
  expect(entries.get("flow")).toBe(before)

  app.attempt("leave")
  app.attempt("back")
  expect(failures).toHaveLength(2)
  expect(kv.load("flow")).toMatchObject({
    status: "ok",
    value: { state: "on", data: 0, children: { leaf: { state: "open" } } },
  })
  app.stop()
})

test("a persister reports a child that could not start", () => {
  const leaf = f.machine("open", { open: {} })
  const flow = f.machine("off", { off: { enter: "on" }, on: { leaf: child(leaf) } })
  const failures: { status: string }[] = []
  const kv = persist.persister(
    { getItem: () => null, setItem() {}, removeItem() {} },
    persist.tree(flow),
    { onError: (failure) => failures.push(failure) },
  )
  const app = f.actor(flow, {
    onError() {},
    children: {
      leaf: {
        initial() {
          throw new Error("no draft")
        },
      },
    },
  })
  kv.attach(app, "flow")
  expect(failures).toEqual([])
  app.attempt("enter")
  expect(failures).toMatchObject([{ status: "invalid" }])
  app.stop()
})

test("persister and asyncPersister attach to tree actors on child commits, joins, refusals, and stop", async () => {
  const autoCodec = persist.tree(grouped)
  const data = new Map<string, string>()
  const errors: unknown[] = []
  const kv = persist.persister(
    {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => void data.set(key, value),
      removeItem: (key) => void data.delete(key),
    },
    autoCodec,
    { onError: (error) => errors.push(error) },
  )

  const app = f.actor(grouped, { clock: virtualClock() })
  const detach = kv.attach(app, "sock")

  app.children.reader!.attempt("finish")
  expect(errors).toEqual([])
  const mid = kv.load("sock")
  if (mid.status !== "ok") throw Error(mid.status)
  const midActor = f.actor(grouped, { clock: virtualClock(), restore: mid.value })
  expect(midActor.children.reader).toBeUndefined()
  expect(midActor.children.writer?.get()).toEqual({ state: "open" })
  midActor.stop()

  app.children.writer!.attempt("finish")
  expect(errors).toEqual([])
  const done = kv.load("sock")
  if (done.status !== "ok") throw Error(done.status)
  expect(at(done.value)).toEqual({ state: "released" })

  // Moving away and retrying re-mounts children and saves once both siblings settle.
  app.attempt("leave")
  app.attempt("retry")
  expect(errors).toEqual([])
  const retried = kv.load("sock")
  if (retried.status !== "ok") throw Error(retried.status)
  expect(at(retried.value)).toEqual({ state: "connected" })

  // Stopping does not overwrite storage with an invalid stopped snapshot.
  app.stop()
  expect(errors).toEqual([])
  detach()

  // Async persister works on trees too and persists parent refusals cleanly.
  const form = f.machine("draft", {
    draft: { send: "sent" },
    sent: {},
  })
  const panel = f.machine("open", {
    open: { form: child(form, { done: { sent: f.to("closed", () => f.refuse("denied")) } }) },
    closed: {},
  })
  const panelCodec = persist.tree(panel)
  const asyncData = new Map<string, string>()
  const asyncErrors: unknown[] = []
  const asyncKv = persist.asyncPersister(
    {
      getItem: async (key) => asyncData.get(key) ?? null,
      setItem: async (key, value) => void asyncData.set(key, value),
    },
    panelCodec,
    { onError: (error) => asyncErrors.push(error) },
  )
  const livePanel = f.actor(panel)
  const binding = asyncKv.attach(livePanel, "panel")
  livePanel.children.form!.view.send.send!()
  await binding.flush()
  livePanel.stop()
  binding.stop()
  expect(asyncErrors).toEqual([])

  const loadedPanel = await asyncKv.load("panel")
  if (loadedPanel.status !== "ok") throw Error(loadedPanel.status)
  const resumedPanel = f.actor(panel, { restore: loadedPanel.value })
  expect(resumedPanel.children.form).toBeUndefined()
  resumedPanel.stop()
})

/** Follow an actor with a persister over a map, and collect what it could not save. */
function follow(app: object, model: object) {
  const saved = new Map<string, string>()
  const errors: string[] = []
  const stop = persist
    .persister(
      {
        getItem: (key) => saved.get(key) ?? null,
        setItem: (key, value) => void saved.set(key, value),
      },
      persist.tree(model as typeof grouped),
      { onError: ({ status }) => errors.push(status) },
    )
    .attach(app as never, "app")
  return { errors, stop, last: () => JSON.parse(saved.get("app")!).value }
}
const leaf = f.machine("open", { open: { finish: "done" }, done: {} })

/** When the actor pauses, seen from the result of the child that its parent throws on. */
const pauses = ["never", "before", "in onError", "after"] as const
test.each(pauses.flatMap((pause) => [1, 2].map((depth) => ({ pause, depth }))))(
  "a result that a parent throws on is reported at depth $depth, when the actor pauses $pause",
  ({ pause, depth }) => {
    const page = f.machine("on", {
      on: {
        nudge: f.stay(),
        leaf: child(leaf, {
          done: {
            done: f.to("end", () => {
              throw new Error("bad result")
            }),
          },
        }),
      },
      end: {},
    })
    const top = f.machine("on", { on: { nudge: f.stay(), page: child(page) } })
    const model = depth === 1 ? page : top
    let leave = () => {}
    const root = f.actor(model as typeof top, {
      run: "observed",
      onError: () => pause === "in onError" && leave(),
    })
    leave = root.subscribe(() => {})
    const { errors, last, stop } = follow(root, model)
    root.attempt("nudge")
    const before = last()
    if (pause === "before") leave()
    const parent = depth === 1 ? (root as unknown as f.ActorOf<typeof page>) : root.children.page!
    parent.children.leaf!.attempt("finish")
    if (pause === "after") leave()
    expect(new Set(errors)).toEqual(new Set(["invalid"]))
    errors.length = 0
    root.attempt("nudge")
    expect(new Set(errors)).toEqual(new Set(["invalid"]))
    expect(last()).toEqual(before)
    stop()
    root.stop()
  },
)

test.each(["nudge", "fail"] as const)(
  "a persister reports a child result when %s ends the run early",
  (type) => {
    const model = f.machine("on", {
      on: {
        nudge: f.stay(),
        fail: f.stay((): void => {
          app.children.leaf!.attempt("finish")
          throw new Error("bad mapper")
        }),
        leaf: child(leaf, { done: { done: "off" } }),
      },
      off: {},
    })
    const app: f.ActorOf<typeof model> = f.actor(model, { maxSteps: 1 })
    const { errors, stop } = follow(app, model)
    app.subscribe(() => app.children.leaf?.attempt("finish"))
    // The listener makes a nudge hit the step limit. The mapper of the other event throws.
    expect(() => (type === "nudge" ? app.attempt(type) : app.attempt(type))).toThrow()
    expect(new Set(errors)).toEqual(new Set(["invalid"]))
    stop()
    app.stop()
  },
)

test("a persister saves a refused child result before a step limit", () => {
  const model = f.machine("on", {
    on: {
      nudge: f.stay(),
      leaf: child(leaf, { done: { done: f.to("off", () => f.refuse("no")) } }),
    },
    off: {},
  })
  const app = f.actor(model, { maxSteps: 2 })
  const { errors, last, stop } = follow(app, model)
  app.subscribe(() => {
    app.children.leaf?.attempt("finish")
    app.attempt("nudge")
  })
  expect(() => app.attempt("nudge")).toThrow(f.FeedbackLoop)
  expect(last().children.leaf).toMatchObject({ state: "done", completion: "refused" })
  expect(errors).toEqual([])
  stop()
  app.stop()
})

test("a persister saves what a child of a child settles on, without another event", () => {
  const page = f.machine("on", {
    on: { leaf: child(leaf, { done: { done: f.to("off", () => f.refuse("no")) } }), leave: "off" },
    off: { back: "on" },
  })
  const model = f.machine("on", { on: { page: child(page) } })
  const app = f.actor(model)
  const { errors, last, stop } = follow(app, model)
  const inside = () => last().children.page
  app.children.page!.attempt("leave")
  expect(inside()).toEqual({ state: "off", children: {} })
  app.children.page!.attempt("back")
  expect(inside()).toEqual({ state: "on", children: { leaf: { state: "open", children: {} } } })
  app.children.page!.children.leaf!.attempt("finish")
  expect(inside()).toMatchObject({ children: { leaf: { state: "done", completion: "refused" } } })
  expect(errors).toEqual([])
  stop()
  app.stop()
})

test("a persister waits for the children that a pause keeps from starting", () => {
  const loud = f.machine("new", {
    new: {
      boot: when(
        () => true,
        f.to("up", () => emit(undefined, "up")),
      ),
    },
    up: {},
  })
  const model = f.machine("off", {
    off: { open: "on" },
    on: { first: child(loud), second: child(leaf) },
  })
  let leave = () => {}
  const app = f.actor(model, {
    run: "observed",
    children: { first: { onOutput: () => leave() } },
  })
  const { errors, last, stop } = follow(app, model)
  leave = app.subscribe(() => {})
  app.attempt("open")
  expect(app.children.second).toBeUndefined()
  expect(errors).toEqual([])
  app.subscribe(() => {})
  expect(last().children).toMatchObject({ first: { state: "up" }, second: { state: "open" } })
  stop()
  app.stop()
})
