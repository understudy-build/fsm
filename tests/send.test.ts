import { at } from "./record.js"
import { expect, expectTypeOf, it } from "vitest"
import * as f from "../src/index.js"
import { emit } from "../src/output.js"
import { simulate } from "../src/verify.js"

const post = f.machine("draft", {
  draft: {
    submit: f.to("saving", (_, { title }: { title: string }) =>
      title ? { title } : f.refuse("missing title"),
    ),
    discard: "gone",
  },
  saving: f.state<{ title: string }>()({
    rename: f.stay((_, { title }: { title: string }) => ({ title })),
    save: f.task<number>()({ input: "title", done: "saved", fail: "failed" }),
    audit: f.task({ input: "title", done: f.stay(({ title }) => ({ title })), fail: "failed" }),
  }),
  saved: {},
  failed: {},
  gone: {},
})

function open(save: () => Promise<number> = async () => 7) {
  const app = f.actor(post, { tasks: { save, audit: async () => {} } })
  const { view } = app
  if (!view.is("draft")) throw Error("expected a draft")
  return { app, draft: view }
}

it("returns a plain step at once and hands out its tasks separately", async () => {
  const { app, draft } = open()
  const step = draft.send.submit({ title: "A" })
  expect(step).toEqual({
    status: "accepted",
    kind: "enter",
    state: "saving",
    data: { title: "A" },
    outputs: [],
  })
  expect(structuredClone(step)).toEqual(step)
  expect(step).not.toHaveProperty("then")
  expect(await step.tasks.save).toEqual({ status: "done", value: 7 })
  app.stop()
})

const poll = f.machine("reading", {
  reading: { read: f.task({ done: "waiting", fail: "waiting" }) },
  waiting: { again: "reading" },
})

it("runs work from creation until stop, whether or not anyone subscribes", async () => {
  const signals: AbortSignal[] = []
  const app = f.actor(poll, {
    tasks: { read: (_, { signal }) => (signals.push(signal), new Promise(() => {})) },
  })
  expect(signals).toHaveLength(1)
  app.subscribe(() => {})()
  expect(signals[0]!.aborted).toBe(false)
  app.stop()
  expect(signals[0]!.aborted).toBe(true)
})

it("runs observed work only while someone subscribes", () => {
  const signals: AbortSignal[] = []
  const app = f.actor(poll, {
    run: "observed",
    initial: "waiting",
    tasks: { read: (_, { signal }) => (signals.push(signal), new Promise(() => {})) },
  })
  app.view.send.again!()
  expect(signals).toHaveLength(0)
  const leave = app.subscribe(() => {})
  expect(signals.map((signal) => signal.aborted)).toEqual([false])
  leave()
  expect(signals.map((signal) => signal.aborted)).toEqual([true])
  expect(app.get()).toEqual({ state: "reading" })
  app.stop()
})

it("answers a send made before anyone subscribes with what its task does later", async () => {
  const job = f.machine("idle", {
    idle: { start: f.request("busy", { until: ["done"] }) },
    busy: { retry: f.to("busy"), work: f.task<number>()({ done: "done", fail: "idle" }) },
    done: {},
  })
  let runs = 0
  const app = f.actor(job, { run: "observed", tasks: { work: async () => ++runs } })
  const start = app.view.send.start!()
  const retry = app.view.send.retry!()
  // The second visit replaced the first before either could start.
  expect(await start.tasks.work).toEqual({ status: "cancelled" })
  expect(runs).toBe(0)
  app.subscribe(() => {})
  expect(await retry.tasks.work).toEqual({ status: "done", value: 1 })
  expect(app.get()).toEqual({ state: "done" })
  app.stop()
})

it("finishes a request once a subscriber lets its work run", async () => {
  const job = f.machine("idle", {
    idle: { start: f.request("busy", { until: ["done"] }) },
    busy: { work: f.task({ done: "done", fail: "idle" }) },
    done: {},
  })
  const app = f.actor(job, { run: "observed", tasks: { work: async () => {} } })
  const start = app.view.send.start!()
  app.subscribe(() => {})
  expect(await start.finished).toEqual({ status: "done", state: "done" })
  app.stop()
})

it("reads a refusal synchronously, and every task of the send reports it", async () => {
  const { app, draft } = open()
  const step = draft.send.submit({ title: "" })
  if (step.status !== "refused") throw Error(step.status)
  expectTypeOf(step.reason).toEqualTypeOf<"missing title">()
  expect(step.reason).toBe("missing title")
  const save = await draft.send.submit({ title: "" }).tasks.save
  expect(save).toEqual({ status: "refused", reason: "missing title" })
  app.stop()
})

it("resolves the tasks of a send from an ended visit as stale", async () => {
  const { app, draft } = open()
  draft.send.discard()
  const step = draft.send.submit({ title: "A" })
  expect(step.status).toBe("stale")
  expect(await step.tasks.save).toEqual({ status: "stale" })
  expect(await draft.send.submit({ title: "A" }).settled).toEqual({
    save: { status: "stale" },
    audit: { status: "stale" },
  })
  app.stop()
})

it("settles every task by name without rejecting", async () => {
  const { app, draft } = open(() => Promise.reject("offline"))
  const { save, audit } = await draft.send.submit({ title: "A" }).settled
  expect(save).toEqual({ status: "failed", error: "offline" })
  expect(audit).toEqual({ status: "cancelled" })
  expect(await draft.send.discard().settled).toEqual({})
  app.stop()
})

it("queues a nested send and reports its later refusal through the task", async () => {
  const model = f.machine("off", {
    off: { on: "on" },
    on: { load: f.to("loading", () => f.refuse("busy")) },
    loading: { read: f.task({ done: "on", fail: "on" }) },
  })
  const lamp = f.actor(model, { tasks: { read: async () => {} } })
  const loads: Promise<unknown>[] = []
  const seen: string[] = []
  lamp.subscribe(() => {
    if (!lamp.view.is("on")) return
    const step = lamp.view.send.load()
    seen.push(step.status)
    loads.push(step.tasks.read)
  })
  lamp.view.send.on!()
  expect(seen).toEqual(["queued"])
  expect(await loads[0]).toEqual({ status: "refused", reason: "busy" })
  lamp.stop()
})

it("offers a task on a route that can stay, and skips it when the task does not start", async () => {
  const form = f.machine(
    "edit",
    { tries: 0 },
    {
      edit: f.state<{ tries: number }>()({
        submit: [f.stay(({ tries }) => (tries ? f.skip : { tries: 1 })), "saving"],
      }),
      saving: { save: f.task<void>()({ done: "saved", fail: "saved" }) },
      saved: {},
    },
  )
  const app = f.actor(form, { tasks: { save: async () => {} } })
  const submit = app.view.send.submit!
  const first = await submit().tasks.save
  expectTypeOf<"skipped">().toExtend<typeof first.status>()
  expect(first).toEqual({ status: "skipped" })
  expect(await submit().tasks.save).toEqual({ status: "done", value: undefined })
  app.stop()
})

it("follows the task that a stay keeps or restarts", async () => {
  const replies = [Promise.withResolvers<number>(), Promise.withResolvers<number>()]
  const titles: string[] = []
  const app = f.actor(post, {
    initial: { state: "saving", data: { title: "A" } },
    tasks: {
      save: (title) => replies[titles.push(title) - 1]!.promise,
      audit: () => new Promise(() => {}),
    },
  })
  const { view } = app
  if (!view.is("saving")) throw Error("expected saving")
  const same = view.send.rename({ title: "A" })
  const next = view.send.rename({ title: "B" })
  expect(titles).toEqual(["A", "B"])
  replies[1]!.resolve(2)
  expect(await same.tasks.save).toEqual({ status: "cancelled" })
  expect(await next.tasks.save).toEqual({ status: "done", value: 2 })
  app.stop()
})

it("lands two sends captured from one view across a stay, then rejects them after the visit", () => {
  const { app } = open()
  app.view.send.submit!({ title: "A" })
  const { view } = app
  if (!view.is("saving")) throw Error("expected saving")
  const { send } = view
  expect(send.rename({ title: "B" }).status).toBe("accepted")
  expect(send.rename({ title: "C" }).status).toBe("accepted")
  expect(app.get()).toEqual({ state: "saving", data: { title: "C" } })
  app.stop()
  expect(send.rename({ title: "D" }).status).toBe("stale")
})

it("reads the live view from the actor and calls events that may be unavailable", () => {
  const { app } = open()
  expect(app.view).toBe(app.view)
  expect(app.view.send.rename?.({ title: "early" })).toBeUndefined()
  // @ts-expect-error submit is not available in every state
  expect(() => app.view.send.rename({ title: "early" })).toThrow(TypeError)
  expect(app.view.send.discard?.().status).toBe("accepted")
  expect(at(app.view)).toEqual({ state: "gone" })
  expect(f.observe(app).get()).toBe(app.view)
  app.stop()
})

it.each([
  { retry: true, state: "again", finished: { status: "cancelled" } },
  { retry: false, state: "done", finished: { status: "done", state: "done" } },
])("ends a request by the branch taken, not by the ones offered: $state", async (expected) => {
  const work = f.machine("idle", {
    idle: { start: f.request("busy", { until: ["done"] }) },
    busy: { finish: [f.to("again", (_, retry: boolean) => (retry ? undefined : f.skip)), "done"] },
    again: { load: f.task({ done: "done", fail: "idle" }) },
    done: {},
  })
  const app = f.actor(work, { tasks: { load: () => new Promise(() => {}) } })
  const start = app.view.send.start!()
  app.view.send.finish!(expected.retry)
  expect(app.get().state).toBe(expected.state)
  expect(await start.finished).toEqual(expected.finished)
  app.stop()
})

it.each(["finish", "cancel"] as const)(
  "%s finishes a request in a state that starts its own task",
  async (event) => {
    const never = () => new Promise<never>(() => {})
    const work = f.machine("idle", {
      idle: {
        start: f.request("busy", { until: ["done", "idle"] }),
        poll: f.task({ done: "done", fail: "done" }),
      },
      busy: { finish: "done", cancel: "idle" },
      done: { audit: f.task({ done: "idle", fail: "idle" }) },
    })
    const app = f.actor(work, { tasks: { poll: never, audit: never } })
    const start = app.view.send.start!()
    app.view.send[event]!()
    expect(await start.finished).toEqual({ status: "done", ...app.get() })
    app.stop()
  },
)

it("reports a send as stale when a startup output stops the actor first", async () => {
  const door = f.machine("new", {
    new: {
      ready: f.when(
        () => true,
        f.to("shut", () => emit(undefined, "ready")),
      ),
    },
    shut: { open: "open" },
    open: { creak: f.task({ done: "shut", fail: "shut" }) },
  })
  const app = f.actor(door, {
    run: "observed",
    tasks: { creak: async () => {} },
    onOutput: () => app.stop(),
  })
  const step = app.view.send.open!()
  expect(step).toEqual({ status: "stale" })
  expect(await step.tasks.creak).toEqual({ status: "stopped" })
  expect(app.get()).toEqual({ state: "shut" })
})

it("reports an error in a send that a starting task makes, and keeps the subscription", async () => {
  const errors: unknown[] = []
  const seen: string[] = []
  const model = f.machine("idle", {
    idle: {
      break: f.to("done", () => {
        throw Error("broken")
      }),
      finish: "done",
      load: f.task({ done: "done", fail: "done" }),
    },
    done: {},
  })
  const app: f.ActorOf<typeof model> = f.actor(model, {
    run: "observed",
    onError: (error) => errors.push(error),
    tasks: {
      load() {
        seen.push(app.view.send.break!().status)
        return new Promise(() => {})
      },
    },
  })
  app.subscribe(({ state }) => seen.push(state))
  expect(errors).toEqual([Error("broken")])
  expect(() => app.view.send.break!()).toThrow("broken")
  app.view.send.finish!()
  expect(seen).toEqual(["queued", "done"])
  app.stop()
})

it("lists the outcome of a task named __proto__", async () => {
  const model = f.machine("idle", {
    idle: { go: "busy" },
    busy: { ["__proto__"]: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { ["__proto__"]: async () => {} } })
  const settled = await app.view.send.go!().settled
  expect(Object.entries(settled)).toEqual([["__proto__", { status: "done" }]])
  app.stop()
})

it("finishes a request on entry even when nobody observes the actor", async () => {
  const door = f.machine("shut", { shut: { open: f.request("open", { until: ["open"] }) }, open: {} })
  const app = f.actor(door, { run: "observed" })
  expect(await app.view.send.open!().finished).toEqual({ status: "done", state: "open" })
})

it("cannot take an event after the actor stops", () => {
  const app = f.actor(poll, { initial: "waiting", tasks: { read: async () => {} } })
  expect(app.can("again")).toBe(true)
  app.stop()
  expect(app.can("again")).toBe(false)
  expect(app.attempt("again")).toEqual({ status: "stale" })
})

it("answers a later send with the result its task already produced", async () => {
  const page = f.machine("shut", {
    shut: { open: "ready" },
    ready: {
      touch: f.stay(() => {}),
      read: f.task<number>()({ done: f.stay(() => {}), fail: "shut" }),
    },
  })
  let reads = 0
  const app = f.actor(page, { tasks: { read: async () => ++reads } })
  const done = { status: "done", value: 1 }
  expect(await app.view.send.open!().tasks.read).toEqual(done)
  expect(await app.view.send.touch!().tasks.read).toEqual(done)
  app.stop()
})

it("delivers a message whose type is known only at run time", () => {
  const door = f.machine("shut", {
    shut: { open: "ajar", knock: f.to("shut") },
    ajar: f.state<string>()({ close: "shut" }),
  })
  const app = f.actor(door)
  const sim = simulate(door)
  const inbox: f.EventOf<typeof door>[] = [
    { type: "knock" },
    { type: "open", data: "wide" },
    { type: "knock" },
  ]
  const answers = inbox.map((message) => {
    const able = app.can(message)
    sim.send(message)
    return [able, app.attempt(message).status]
  })
  expect(answers).toEqual([
    [true, "accepted"],
    [true, "accepted"],
    [false, "ignored"],
  ])
  expect(app.get()).toEqual({ state: "ajar", data: "wide" })
  expect(sim.get()).toEqual(app.get())
})

it("gives one promise for all outcomes, however often it is read", async () => {
  const app = f.actor(poll, { initial: "waiting", tasks: { read: async () => {} } })
  const step = app.view.send.again!()
  expect(step.settled).toBe(step.settled)
  expect(await step.settled).toEqual({ read: { status: "done" } })
})
