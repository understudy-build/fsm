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
  const app = f.actor(model, { tasks: { read: async () => {} } }).start()
  const run = app.at("idle")!.load()
  expect(() => app.at("busy")!.edit()).toThrow("invalid edit")
  expect(await run).toEqual({ read: { _tag: "done", value: undefined } })
  expect(app.get()._tag).toBe("ready")
  app.stop()
})

it("settles the workflow independently when its first state matches", async () => {
  const read = Promise.withResolvers<string>()
  const model = f.machine("idle", {
    idle: { open: f.request("busy", { until: ["busy"] }) },
    busy: { read: f.task<string>()({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { read: () => read.promise } }).start()
  const run = app.at("idle")!.open()
  expect(await run).toEqual({ _tag: "busy" })
  read.resolve("Ada")
  expect(await run.read).toEqual({ _tag: "done", value: "Ada" })
  app.stop()
})

it("shares an activation before and after its reply, and starts fresh on re-entry", async () => {
  const pages = f.group(
    { one: { next: "two" }, two: { back: "one", close: "idle" } },
    {
      read: f.task<number>()({ done: f.stay(() => ({})), fail: "idle" }),
    },
  )
  const model = f.machine("idle", { idle: { open: "one" }, ...pages.states })
  let count = 0
  const app = f.actor(model, { tasks: { read: async () => ++count } }).start()
  const first = app.at("idle")!.open()
  const second = app.at("one")!.next()
  expect(await first).toEqual({ read: { _tag: "done", value: 1 } })
  expect(await second).toEqual(await first)
  expect(await app.at("two")!.back()).toEqual(await first)
  await app.at("one")!.next()
  app.at("two")!.close()
  expect(await app.at("idle")!.open()).toEqual({ read: { _tag: "done", value: 2 } })
  app.stop()
})

it("preserves workflow and named task results when a chart contains nested states", async () => {
  const model = f.machine("idle", {
    idle: { open: f.request("busy", { until: ["ready", "idle"] }) },
    busy: { read: f.task({ done: "ready", fail: "idle" }) },
    ready: {},
    settings: f.nest("account", { account: {} })(),
  })
  const app = f.actor(model, { tasks: { read: async () => {} } }).start()
  const run = app.at("idle")!.open()
  expect(await run.read).toEqual({ _tag: "done", value: undefined })
  expect(await run).toEqual({ _tag: "ready" })
  app.stop()
})

it("keeps history synchronous when its initial leaf owns a task", () => {
  const model = f.machine("idle", {
    idle: { resume: f.history("open") },
    open: f.nest("busy", { busy: { read: f.task({ done: "idle", fail: "idle" }) } })(),
  })
  const app = f.actor(model, { tasks: { read: async () => {} } }).start()
  const step = app.at("idle")!.resume()
  expect(step._tag).toBe("accepted")
  app.stop()
})

it("infers direct task values from explicit contracts", async () => {
  const model = f.machine<{
    state: f.Cases<{ idle: void; busy: void; ready: { amount: number } }>
    event: f.Cases<{ open: void }>
  }>()({
    initial: "idle",
    states: {
      idle: { open: "busy" },
      busy: { read: f.task({ done: "ready", fail: "idle" }) },
      ready: f.state<{ amount: number }>()({}),
    },
  })
  const app = f.actor(model, { tasks: { read: async () => ({ amount: 42 }) } }).start()
  const { read } = await app.at("idle")!.open()
  if (read._tag !== "done") throw Error(read._tag)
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
  const app = f.actor(model, { tasks: { read: async () => {} } }).start()
  const { read } = await app.at("idle")!.open()
  expectTypeOf<"skipped">().toExtend<typeof read._tag>()
  expect(read._tag).toBe("skipped")
  app.stop()
})

it("resolves both the request target and completion states in the declaring scope", async () => {
  const model = f.machine("account", {
    account: f.nest("idle", {
      idle: { load: f.request("busy", { until: ["ready", "idle"] }) },
      busy: { read: f.task({ done: "ready", fail: "idle" }) },
      ready: {},
    })(),
    busy: {},
    ready: {},
  })
  const app = f.actor(model, { tasks: { read: async () => {} } }).start()
  const run = app.at("account.idle")!.load()
  expect((await run.read)._tag).toBe("done")
  const result = await run
  expectTypeOf(result._tag).toEqualTypeOf<
    "account.ready" | "account.idle" | "stopped" | "stale" | "cancelled"
  >()
  expect(result).toEqual({ _tag: "account.ready" })
  app.stop()
})

it("keeps the task result when the last subscriber leaves a finishing write", async () => {
  const write = Promise.withResolvers<void>()
  const model = f.machine("idle", {
    idle: { save: f.request("saving", { until: ["saved", "idle"] }) },
    saving: { write: f.task({ onUnsubscribe: "finish", done: "saved", fail: "idle" }) },
    saved: {},
  })
  const app = f.actor(model, { tasks: { write: () => write.promise } })
  const unsubscribe = app.subscribe(() => {})
  const run = app.at("idle")!.save()
  unsubscribe()
  expect(await run).toEqual({ _tag: "cancelled" })
  write.resolve()
  expect(await run.write).toEqual({ _tag: "done", value: undefined })
  expect(app.get()._tag).toBe("saved")
  app.stop()
})

it("cancels a queued send when feedback interrupts entry before its task starts", async () => {
  const model = f.machine("idle", {
    idle: { open: "next" },
    next: { load: "busy" },
    busy: { change: f.stay(() => ({})), read: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { maxSteps: 2, tasks: { read: async () => {} } })
  let run: Promise<unknown> | undefined
  app.subscribe((state) => {
    if (state._tag === "next") run = app.at("next")!.load()
    if (state._tag === "busy") app.at("busy")!.change()
  })
  expect(() => app.at("idle")!.open()).toThrow(f.FeedbackLoop)
  expect(await run).toEqual({ read: { _tag: "cancelled" } })
  app.stop()
})

it("binds a sibling send to the retained task before subscribers can change its key", async () => {
  const page = f.state<{ city: string }>()
  const pages = f.group(
    {
      one: page({ next: "two" }),
      two: page({ edit: f.stay((_, { city }: { city: string }) => ({ city })) }),
    },
    { read: f.task<string>()({ input: "city", done: "idle", fail: "idle" }) },
  )
  const model = f.machine("idle", { idle: { open: "one" }, ...pages.states })
  const app = f.actor(model, { tasks: { read: async (city) => city } }).start()
  app.subscribe((state) => {
    if (state._tag === "two" && state.city === "Paris") app.at("two")!.edit({ city: "Lyon" })
  })
  const open = app.at("idle")!.open({ city: "Paris" })
  const next = app.at("one")!.next({ city: "Paris" })
  expect(await open).toEqual({ read: { _tag: "cancelled" } })
  expect(await next).toEqual({ read: { _tag: "cancelled" } })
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
  const app = f
    .actor(model, {
      tasks: {
        read: async (city) => {
          searches.push(city)
          return city
        },
      },
    })
    .start()
  app.subscribe((state) => {
    if (state._tag === "busy" && state.city === "Paris") app.at("busy")!.edit({ city: "Lyon" })
  })
  expect(await app.at("idle")!.open({ city: "Paris" })).toEqual({ read: { _tag: "cancelled" } })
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
    const app = f
      .actor(model, {
        tasks: {
          lookup: (query, { signal }) =>
            new Promise<string>((reply) => calls.push({ query, signal, reply })),
        },
      })
      .start()
    app.at("idle")!.search({ query: "Rome" })
    app.at("loading")!.search({ query: "Paris" })
    const aborted = calls.map(({ signal }) => signal.aborted)
    calls[0]!.reply("Forum")
    calls[1]?.reply("Louvre")
    await expect.poll(() => app.get()._tag).toBe("ready")
    app.stop()
    return { asked: calls.map(({ query }) => query), aborted, state: app.get() }
  }
  expect(await type(follow)).toEqual({
    asked: ["Rome", "Paris"],
    aborted: [true, false],
    state: { _tag: "ready", query: "Paris", hit: "Louvre" },
  })
  expect(await type(pin)).toEqual({
    asked: ["Rome"],
    aborted: [false],
    state: { _tag: "ready", query: "Paris", hit: "Forum" },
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
  let load: (Promise<unknown> & { read: Promise<unknown> }) | undefined
  app.subscribe((state) => {
    if (state._tag === "next") load = app.at("next")!.load()
  })
  expect(() => app.at("idle")!.open()).toThrow(f.FeedbackLoop)
  expect(await load?.read).toEqual({ _tag: "cancelled" })
  expect(await load).toEqual({ _tag: "cancelled" })
  app.stop()
})

it("captures ordinary destinations without treating extra fields as workflow options", async () => {
  const go = { ...f.to("busy", () => ({})), until: ["idle"] }
  const model = f.machine("idle", {
    idle: { go },
    busy: { read: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { read: async () => {} } }).start()
  const run = app.at("idle")!.go()
  expect((await run.read)._tag).toBe("done")
  app.stop()
  expect(await run).toEqual({ read: { _tag: "done", value: undefined } })
})

it("snapshots completion states when compiling a workflow", async () => {
  const until: ["idle"] = ["idle"]
  const model = f.machine("idle", {
    idle: { go: f.request("busy", { until }) },
    busy: { read: f.task({ done: "idle", fail: "idle" }) },
  })
  until.pop()
  const app = f.actor(model, { tasks: { read: async () => {} } }).start()
  const run = app.at("idle")!.go()
  await run.read
  app.stop()
  expect(await run).toEqual({ _tag: "idle" })
})

it("gives local handlers precedence when either side declares a workflow", async () => {
  const model = f.machine("active", {
    active: f.nest("a", {
      a: { go: f.request("b", { until: ["b"] }) },
      b: { back: "a" },
    })({ go: "a", back: f.request("b", { until: ["b"] }) }),
  })
  const app = f.actor(model).start()
  expect(await app.at("active.a")!.go()).toEqual({ _tag: "active.b" })
  expect(app.at("active.b")!.back()._tag).toBe("accepted")
  app.stop()
})

it.each(["idle", "busy"] as const)("types and dispatches a union destination of %s", async (target) => {
  const model = f.machine("idle", {
    idle: { go: f.to(target, () => ({})) },
    busy: { read: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { read: async () => {} } }).start()
  const run = app.at("idle")!.go()
  // @ts-expect-error a task destination must be awaited before inspecting its tag
  void run._tag
  const result = await run
  // @ts-expect-error the send may have entered the task state
  void result._tag
  const { _tag } = "read" in result ? result.read : result
  expectTypeOf<"done" | "accepted">().toExtend<typeof _tag>()
  expect(_tag).toBe(target === "busy" ? "done" : "accepted")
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
  const app = f
    .actor(model, {
      tasks: {
        write: async ({ user }) => {
          writes.push(user)
        },
      },
    })
    .start()
  expect(await app.at("idle")!.go({ user: "missing" })).toEqual({ write: { _tag: "skipped" } })
  expect(writes).toEqual([])
  app.stop()
})

it("follows a shared task through an automatic sibling transition", async () => {
  const pages = f.group(
    { one: { next: "two" }, two: { redirect: f.when(() => true, "three") }, three: {} },
    { read: f.task<number>()({ done: f.stay(() => ({})), fail: "idle" }) },
  )
  const model = f.machine("idle", { idle: { open: "one" }, ...pages.states })
  let reads = 0
  const app = f.actor(model, { tasks: { read: async () => ++reads } }).start()
  const first = app.at("idle")!.open()
  const second = app.at("one")!.next()
  expect(app.get()._tag).toBe("three")
  expect(await first).toEqual({ read: { _tag: "done", value: 1 } })
  expect(await second.read).toEqual({ _tag: "done", value: 1 })
  expect(await second).toEqual(await first)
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
  const app = f
    .actor(parent, {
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
    .start()
  const run = app.children.form!.at("idle")!.finish()
  expect(await run.save).toEqual({ _tag: "cancelled" })
  expect(await run).toEqual({ save: { _tag: "cancelled" } })
  expect(app.get()._tag).toBe("closed")
  expect(writes).toBe(0)
  app.stop()
})

it.each([true, false])("preserves task alternatives alongside history (resume %s)", async (resume) => {
  const model = f.machine("idle", {
    idle: { go: resume ? f.history("pages") : "busy" },
    pages: f.nest("page", { page: {} })(),
    busy: { read: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { read: async () => {} } }).start()
  const run = app.at("idle")!.go()
  // @ts-expect-error a task send has no synchronous tag
  void run._tag
  const result = await run
  const { _tag } = "read" in result ? result.read : result
  expectTypeOf<"done" | "accepted">().toExtend<typeof _tag>()
  expect(_tag).toBe(resume ? "accepted" : "done")
  app.stop()
})

it.each([true, false])("preserves task alternatives alongside stay (stay %s)", async (stay) => {
  const go: f.Route<unknown, unknown, null | "busy", {}> = stay
    ? f.stay(() => ({}))
    : f.to("busy", () => ({}))
  const model = f.machine("idle", {
    idle: { go },
    busy: { read: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { read: async () => {} } }).start()
  const run = app.at("idle")!.go()
  // @ts-expect-error a task send has no synchronous tag
  void run._tag
  const result = await run
  const { _tag } = "read" in result ? result.read : result
  expectTypeOf<"done" | "accepted">().toExtend<typeof _tag>()
  expect(_tag).toBe(stay ? "accepted" : "done")
  app.stop()
})

it("includes skipped when just one specification in a union has a guard", async () => {
  type Routes = { done: "idle"; fail: "idle" }
  function load(spec: Routes | (Routes & { when: () => boolean })) {
    const model = f.machine("idle", {
      idle: { go: "busy" },
      busy: { read: f.task(spec) },
    })
    return f.actor(model, { tasks: { read: async () => {} } }).start()
  }
  const app = load({ when: () => false, done: "idle", fail: "idle" })
  const { read } = await app.at("idle")!.go()
  expectTypeOf<"skipped">().toExtend<typeof read._tag>()
  expect(read._tag).toBe("skipped")
  app.stop()
})

function completion(then: unknown) {
  // oxlint-disable-next-line unicorn/no-thenable -- Test promise assimilation of extra payload fields.
  return { id: 1, then }
}

it("rejects a callable then before committing a workflow result", async () => {
  const model = f.machine("idle", {
    idle: { open: "editing" },
    editing: {
      go: f.request("done", { until: ["done"] }),
      read: f.task({ done: "idle", fail: "idle" }),
    },
    done: f.state<{ id: number }>()({}),
  })
  const app = f.actor(model, { tasks: { read: () => new Promise<void>(() => {}) } }).start()
  const pending = app.at("idle")!.open()
  const send = app.at("editing")!
  const payload = completion((resolve: (value: string) => void) => resolve("wrong result"))
  expect(() => send.go(payload)).toThrow(/then/)
  expect(app.get()).toEqual({ _tag: "editing" })
  const valid = completion("later")
  expect(await send.go(valid)).toEqual({ _tag: "done", ...valid })
  expect(await pending).toEqual({ read: { _tag: "cancelled" } })
  app.stop()
})

it("cancels the waiting workflow and reports invalid asynchronous completion", async () => {
  const payload = completion((resolve: (value: string) => void) => resolve("wrong result"))
  const model = f.machine("idle", {
    idle: { go: f.request("busy", { until: ["done"] }) },
    busy: { read: f.task({ done: f.to("done", (): { id: number } => payload), fail: "idle" }) },
    done: f.state<{ id: number }>()({}),
  })
  const errors: unknown[] = []
  const app = f
    .actor(model, { tasks: { read: async () => {} }, onError: (cause) => errors.push(cause) })
    .start()
  const run = app.at("idle")!.go()
  expect(await run.read).toEqual({ _tag: "done", value: undefined })
  expect(await run).toEqual({ _tag: "cancelled" })
  expect(errors).toEqual([expect.objectContaining({ message: expect.stringMatching(/then/) })])
  expect(app.get()._tag).toBe("busy")
  app.stop()
})
