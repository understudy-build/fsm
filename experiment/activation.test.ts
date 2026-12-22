import { at } from "../tests/record.js"
import { expect, expectTypeOf, it } from "vitest"
import * as f from "@local/fsm"

it("keeps a pending send when a different action throws before commit", async () => {
  const model = f.machine("idle", {
    idle: { load: "busy" },
    busy: {
      edit: f.stay(() => {
        throw new Error("invalid edit")
      }),
      read: f.task({ done: "ready", fail: "idle" }),
    },
    ready: {},
  })
  const app = f.actor(model, { tasks: { read: async () => {} } })
  const run = app.view.send.load!()
  expect(() => app.view.send.edit!()).toThrow("invalid edit")
  expect(await run.settled).toEqual({ read: { status: "done", value: undefined } })
  expect(app.get().state).toBe("ready")
  app.stop()
})

it("settles the workflow independently when its first state matches", async () => {
  const read = Promise.withResolvers<string>()
  const model = f.machine("idle", {
    idle: { open: f.request("busy", { until: ["busy"] }) },
    busy: { read: f.task<string>()({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { read: () => read.promise } })
  const run = app.view.send.open!()
  expect(await run.finished).toEqual({ status: "done", state: "busy" })
  read.resolve("Ada")
  expect(await run.tasks.read).toEqual({ status: "done", value: "Ada" })
  app.stop()
})

it("shares an activation before and after its reply, and starts fresh on re-entry", async () => {
  const model = f.machine("idle", {
    idle: { open: "one" },
    pages: f.group(
      { one: { next: "two" }, two: { back: "one", close: "idle" } },
      {
        read: f.task<number>()({ done: f.stay(() => {}), fail: "idle" }),
      },
    ),
  })
  let count = 0
  const app = f.actor(model, { tasks: { read: async () => ++count } })
  const first = app.view.send.open!()
  const second = app.view.send.next!()
  expect(await first.settled).toEqual({ read: { status: "done", value: 1 } })
  expect(await second.settled).toEqual(await first.settled)
  expect(await app.view.send.back!().settled).toEqual(await first.settled)
  await app.view.send.next!().settled
  app.view.send.close!()
  expect(await app.view.send.open!().settled).toEqual({ read: { status: "done", value: 2 } })
  app.stop()
})

it("preserves workflow and named task results when a chart contains nested states", async () => {
  const model = f.machine("idle", {
    idle: { open: f.request("busy", { until: ["ready", "idle"] }) },
    busy: { read: f.task({ done: "ready", fail: "idle" }) },
    ready: { configure: "settings" },
    settings: f.nest("account", { account: {} })(),
  })
  const app = f.actor(model, { tasks: { read: async () => {} } })
  const run = app.view.send.open!()
  expect(await run.tasks.read).toEqual({ status: "done", value: undefined })
  expect(await run.finished).toEqual({ status: "done", state: "ready" })
  app.stop()
})

it("keeps history synchronous when its initial leaf owns a task", () => {
  const model = f.machine("idle", {
    idle: { resume: f.history("open") },
    open: f.nest("busy", { busy: { read: f.task({ done: "idle", fail: "idle" }) } })(),
  })
  const app = f.actor(model, { tasks: { read: async () => {} } })
  const step = app.view.send.resume!()
  expect(step.status).toBe("accepted")
  app.stop()
})

it("infers direct task values from explicit contracts", async () => {
  const model = f.machine<{
    state: { idle: void; busy: void; ready: { amount: number } }
    event: { open: void }
  }>()({
    initial: "idle",
    states: {
      idle: { open: "busy" },
      busy: { read: f.task({ done: "ready", fail: "idle" }) },
      ready: f.state<{ amount: number }>()({}),
    },
  })
  const app = f.actor(model, { tasks: { read: async () => ({ amount: 42 }) } })
  const { read } = await app.view.send.open!().settled
  if (read.status !== "done") throw Error(read.status)
  expectTypeOf(read.value.amount).toEqualTypeOf<number>()
  expect(read.value).toEqual({ amount: 42 })
  app.stop()
})

it("includes skipped for conditionally supplied guards", async () => {
  const guard = (enabled: boolean) => (enabled ? { when: () => false } : {})
  const model = f.machine("idle", {
    idle: { open: "busy" },
    busy: { read: f.task({ ...guard(true), done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { read: async () => {} } })
  const { read } = await app.view.send.open!().settled
  expectTypeOf<"skipped">().toExtend<typeof read.status>()
  expect(read.status).toBe("skipped")
  app.stop()
})

it("resolves both the request target and completion states in the declaring scope", async () => {
  const model = f.machine({
    initial: "account",
    starts: ["busy", "ready"],
    states: {
      account: f.nest("idle", {
        idle: { load: f.request("busy", { until: ["ready", "idle"] }) },
        busy: { read: f.task({ done: "ready", fail: "idle" }) },
        ready: {},
      })(),
      busy: {},
      ready: {},
    },
  })
  const app = f.actor(model, { tasks: { read: async () => {} } })
  const run = app.view.send.load!()
  expect((await run.tasks.read).status).toBe("done")
  const result = await run.finished
  if (result.status !== "done") throw Error(result.status)
  expectTypeOf(result.state).toEqualTypeOf<"account.ready" | "account.idle">()
  expect(at(result)).toEqual({ state: "account.ready" })
  app.stop()
})

it("keeps the task result when the last subscriber leaves a finishing write", async () => {
  const write = Promise.withResolvers<void>()
  const model = f.machine("idle", {
    idle: { save: f.request("saving", { until: ["saved", "idle"] }) },
    saving: { write: f.task({ onUnsubscribe: "finish", done: "saved", fail: "idle" }) },
    saved: {},
  })
  const app = f.actor(model, { run: "observed", tasks: { write: () => write.promise } })
  const unsubscribe = app.subscribe(() => {})
  const run = app.view.send.save!()
  unsubscribe()
  expect(await run.finished).toEqual({ status: "cancelled" })
  write.resolve()
  expect(await run.tasks.write).toEqual({ status: "done", value: undefined })
  expect(app.get().state).toBe("saved")
  app.stop()
})

it("cancels a queued send when feedback interrupts entry before its task starts", async () => {
  const model = f.machine("idle", {
    idle: { open: "next" },
    next: { load: "busy" },
    busy: { change: f.stay(() => {}), read: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { maxSteps: 2, tasks: { read: async () => {} } })
  const loads: Promise<unknown>[] = []
  app.subscribe((state) => {
    if (state.state === "next") loads.push(app.view.send.load!().settled)
    if (state.state === "busy") app.view.send.change!()
  })
  expect(() => app.view.send.open!()).toThrow(f.FeedbackLoop)
  expect(await loads[0]).toEqual({ read: { status: "cancelled" } })
  app.stop()
})

it("binds a sibling send to the retained task before subscribers can change its key", async () => {
  const page = f.state<{ city: string }>()
  const model = f.machine("idle", {
    idle: { open: "one" },
    pages: f.group(
      {
        one: page({ next: "two" }),
        two: page({ edit: f.stay((_, { city }: { city: string }) => ({ city })) }),
      },
      { read: f.task<string>()({ input: "city", done: "idle", fail: "idle" }) },
    ),
  })
  const app = f.actor(model, { tasks: { read: async (city) => city } })
  app.subscribe((state) => {
    if (state.state === "two" && state.data.city === "Paris") app.view.send.edit!({ city: "Lyon" })
  })
  const open = app.view.send.open!({ city: "Paris" })
  const next = app.view.send.next!({ city: "Paris" })
  expect(await open.settled).toEqual({ read: { status: "cancelled" } })
  expect(await next.settled).toEqual({ read: { status: "cancelled" } })
  app.stop()
})

it("cancels the original send when a subscriber rekeys work before startup", async () => {
  const model = f.machine("idle", {
    idle: { open: "busy" },
    busy: f.state<{ city: string }>()({
      edit: f.stay((_, { city }: { city: string }) => ({ city })),
      read: f.task<string>()({ input: "city", done: "idle", fail: "idle" }),
    }),
  })
  const searches: string[] = []
  const app = f.actor(model, {
    tasks: {
      read: async (city) => {
        searches.push(city)
        return city
      },
    },
  })
  app.subscribe((state) => {
    if (state.state === "busy" && state.data.city === "Paris") app.view.send.edit!({ city: "Lyon" })
  })
  expect(await app.view.send.open!({ city: "Paris" }).settled).toEqual({
    read: { status: "cancelled" },
  })
  expect(searches).toEqual(["Lyon"])
  app.stop()
})

it("answers the latest query, unless the author pins the first request", async () => {
  const query = f.state<{ query: string }>()
  const typing = f.stay((_, { query }: { query: string }) => ({ query }))
  const found = f.to("ready", ({ query }: { query: string }, hit: string) => ({ query, hit }))
  const ready = f.state<{ query: string; hit: string }>()({})
  const follow = f.machine("idle", {
    idle: { search: "loading" },
    loading: query({
      search: typing,
      lookup: f.task<string>()({ input: "query", done: found, fail: "idle" }),
    }),
    ready,
  })
  const pin = f.machine("idle", {
    idle: { search: "loading" },
    loading: query({
      search: typing,
      lookup: f.task<string>()({ input: "query", key: () => 0, done: found, fail: "idle" }),
    }),
    ready,
  })
  async function type(model: typeof follow | typeof pin) {
    const calls: { query: string; signal: AbortSignal; reply: (hit: string) => void }[] = []
    const app = f.actor(model, {
      tasks: {
        lookup: (query, { signal }) =>
          new Promise<string>((reply) => calls.push({ query, signal, reply })),
      },
    })
    app.view.send.search!({ query: "Rome" })
    app.view.send.search!({ query: "Paris" })
    const aborted = calls.map(({ signal }) => signal.aborted)
    calls[0]!.reply("Forum")
    calls[1]?.reply("Louvre")
    await expect.poll(() => app.get().state).toBe("ready")
    app.stop()
    return { asked: calls.map(({ query }) => query), aborted, state: app.get() }
  }
  expect(await type(follow)).toEqual({
    asked: ["Rome", "Paris"],
    aborted: [true, false],
    state: { state: "ready", data: { query: "Paris", hit: "Louvre" } },
  })
  expect(await type(pin)).toEqual({
    asked: ["Rome"],
    aborted: [false],
    state: { state: "ready", data: { query: "Paris", hit: "Forum" } },
  })
})

it("settles a discarded service reply at the feedback limit", async () => {
  const model = f.machine("idle", {
    idle: { open: "next" },
    next: { load: f.request("busy", { until: ["idle"] }) },
    busy: { read: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, {
    maxSteps: 2,
    tasks: {
      read() {
        throw Error("offline")
      },
    },
  })
  const loads: { settled: Promise<unknown>; finished: Promise<unknown> }[] = []
  app.subscribe((state) => {
    if (state.state === "next") loads.push(app.view.send.load!())
  })
  expect(() => app.view.send.open!()).toThrow(f.FeedbackLoop)
  expect(await loads[0]!.settled).toEqual({ read: { status: "cancelled" } })
  expect(await loads[0]!.finished).toEqual({ status: "cancelled" })
  app.stop()
})

it("captures ordinary destinations without treating extra fields as workflow options", async () => {
  const go = { ...f.to("busy", () => {}), until: ["idle"] }
  const model = f.machine("idle", {
    idle: { go },
    busy: { read: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { read: async () => {} } })
  const run = app.view.send.go!()
  expect((await run.tasks.read).status).toBe("done")
  app.stop()
  expect(await run.settled).toEqual({ read: { status: "done", value: undefined } })
})

it("snapshots completion states when compiling a workflow", async () => {
  const until: ["idle"] = ["idle"]
  const model = f.machine("idle", {
    idle: { go: f.request("busy", { until }) },
    busy: { read: f.task({ done: "idle", fail: "idle" }) },
  })
  until.pop()
  const app = f.actor(model, { tasks: { read: async () => {} } })
  const run = app.view.send.go!()
  await run.tasks.read
  app.stop()
  expect(await run.finished).toEqual({ status: "done", state: "idle" })
})

it("gives local handlers precedence when either side declares a workflow", async () => {
  const model = f.machine("active", {
    active: f.nest("a", {
      a: { go: f.request("b", { until: ["b"] }) },
      b: { back: "a" },
    })({ go: "a", back: f.request("b", { until: ["b"] }) }),
  })
  const app = f.actor(model)
  const { view } = app
  if (!view.is("active.a")) throw Error("expected a")
  expect(await view.send.go().finished).toEqual({ status: "done", state: "active.b" })
  expect(app.view.send.back!().status).toBe("accepted")
  app.stop()
})

it.each(["idle", "busy"] as const)("types and dispatches a union destination of %s", async (target) => {
  const model = f.machine("idle", {
    idle: { go: f.to(target, () => {}) },
    busy: { read: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { read: async () => {} } })
  const run = app.view.send.go!()
  expect(run.status).toBe("accepted")
  // @ts-expect-error the send may have entered the state without the task
  void run.tasks.read
  expect("read" in run.tasks && (await run.tasks.read).status).toBe(target === "busy" && "done")
  app.stop()
})

it("does not start a write when the guard lookup misses", async () => {
  const enabled: Record<string, boolean> = { admin: true }
  const model = f.machine("idle", {
    idle: { go: "busy" },
    busy: f.state<{ user: string }>()({
      write: f.task({ when: ({ user }) => enabled[user]!, done: "idle", fail: "idle" }),
    }),
  })
  const writes: string[] = []
  const app = f.actor(model, {
    tasks: {
      write: async ({ user }) => {
        writes.push(user)
      },
    },
  })
  expect(await app.view.send.go!({ user: "missing" }).settled).toEqual({ write: { status: "skipped" } })
  expect(writes).toEqual([])
  app.stop()
})

it("follows a shared task through an automatic sibling transition", async () => {
  const model = f.machine("idle", {
    idle: { open: "one" },
    pages: f.group(
      { one: { next: "two" }, two: { redirect: f.when(() => true, "three") }, three: {} },
      { read: f.task<number>()({ done: f.stay(() => {}), fail: "idle" }) },
    ),
  })
  let reads = 0
  const app = f.actor(model, { tasks: { read: async () => ++reads } })
  const first = app.view.send.open!()
  const second = app.view.send.next!()
  expect(app.get().state).toBe("three")
  expect(await first.settled).toEqual({ read: { status: "done", value: 1 } })
  expect(await second.tasks.read).toEqual({ status: "done", value: 1 })
  expect(await second.settled).toEqual(await first.settled)
  expect(reads).toBe(1)
  app.stop()
})

it("cancels work on a child exit before the task can start", async () => {
  const child = f.machine("idle", {
    idle: { finish: "done" },
    done: { save: f.task({ done: "idle", fail: "idle" }) },
  })
  const parent = f.machine("editing", {
    editing: { form: f.child(child, { done: { done: "closed" } }) },
    closed: {},
  })
  let writes = 0
  const app = f.actor(parent, {
    children: {
      form: {
        tasks: {
          save: async () => {
            writes++
          },
        },
      },
    },
  })
  const run = app.children.form!.view.send.finish!()
  expect(await run.tasks.save).toEqual({ status: "cancelled" })
  expect(await run.settled).toEqual({ save: { status: "cancelled" } })
  expect(app.get().state).toBe("closed")
  expect(writes).toBe(0)
  app.stop()
})

it.each([true, false])("preserves task alternatives alongside history (resume %s)", async (resume) => {
  const model = f.machine("idle", {
    idle: { go: resume ? f.history("pages") : "busy" },
    pages: f.nest("page", { page: {} })(),
    busy: { read: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { read: async () => {} } })
  const run = app.view.send.go!()
  expect(run.status).toBe("accepted")
  // @ts-expect-error the send may have landed on a state without the task
  void run.tasks.read
  expect("read" in run.tasks && (await run.tasks.read).status).toBe(!resume && "done")
  app.stop()
})

it.each([true, false])("preserves task alternatives alongside stay (stay %s)", async (stay) => {
  const go: f.Route<unknown, unknown, null | "busy", void> = stay
    ? f.stay(() => {})
    : f.to("busy", () => {})
  const model = f.machine("idle", {
    idle: { go },
    busy: { read: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { read: async () => {} } })
  const run = app.view.send.go!()
  expect(run.status).toBe("accepted")
  // @ts-expect-error the send may have landed on a state without the task
  void run.tasks.read
  expect("read" in run.tasks && (await run.tasks.read).status).toBe(!stay && "done")
  app.stop()
})

it("includes skipped when just one specification in a union has a guard", async () => {
  type Routes = { done: "idle"; fail: "idle" }
  function load(spec: Routes | (Routes & { when: () => boolean })) {
    const model = f.machine("idle", {
      idle: { go: "busy" },
      busy: { read: f.task(spec) },
    })
    return f.actor(model, { tasks: { read: async () => {} } })
  }
  const app = load({ when: () => false, done: "idle", fail: "idle" })
  const { read } = await app.view.send.go!().settled
  expectTypeOf<"skipped">().toExtend<typeof read.status>()
  expect(read.status).toBe("skipped")
  app.stop()
})
