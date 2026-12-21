import { emit } from "../src/output.js"
import { waitFor, Stopped } from "../src/wait.js"
import { match as matchOutput } from "../src/index.js"
import { record } from "./record.js"
import { afterEach, expect, expectTypeOf, test, vi } from "vitest"
import {
  after,
  group,
  actor,
  machine,
  refuse,
  state,
  to,
  stay,
  watch,
  type ActorOf,
  type Cases,
} from "../src/index.js"
import { search, searchBox, type Lookup } from "../examples/search.js"

afterEach(() => {
  vi.useRealTimers()
})

function session() {
  const calls: (Parameters<Lookup>[1] & ReturnType<typeof Promise.withResolvers<readonly string[]>>)[] =
    []
  const recorded: string[] = []
  const box = searchBox(
    (_, scope) => {
      const call = { ...scope, ...Promise.withResolvers<readonly string[]>() }
      calls.push(call)
      return call.promise
    },
    (query) => recorded.push(query),
  ).start()
  return { box, calls, recorded }
}
const query = (name: string) => ({ _tag: "search", query: name }) as const

test("late replies, progress and errors cannot cross a visit, even with identical data", async () => {
  const { box, calls, recorded } = session()
  box.attempt(query("A"))
  calls[0]!.progress(1)
  expect(box.can(query(" A "))).toBe(false)
  box.attempt(query(" A "))
  expect(box.get()).toEqual({ _tag: "loading", query: "A", received: 1 })
  box.attempt(query("B"))
  box.attempt("cancel")
  box.attempt(query("A"))
  expect(calls.map((c) => c.signal.aborted)).toEqual([true, true, false])
  calls[0]!.progress(100)
  calls[0]!.resolve(["stale"])
  calls[1]!.reject(new Error("late"))
  const ready = waitFor(box, "ready")
  calls[2]!.resolve(["fresh"])
  expect(await ready).toEqual({ _tag: "ready", query: "A", hits: ["fresh"] })
  expect(recorded).toEqual(["A"])
  expect(calls[2]!.signal.aborted).toBe(true)
  box.stop()
})

test("a timeout stays anchored during progress, releases the request and permits retry", async () => {
  vi.useFakeTimers()
  const { box, calls } = session()
  expect(box.can(query("  "))).toBe(false)
  box.attempt(query("ocean"))
  vi.advanceTimersByTime(4999)
  calls[0]!.progress(2)
  vi.advanceTimersByTime(1)
  expect(box.get()).toEqual({ _tag: "failed", query: "ocean", error: "timeout" })
  expect(calls[0]!.signal.aborted).toBe(true)
  box.attempt("retry")
  calls[1]!.reject(new Error("network"))
  expect((await waitFor(box, "failed")).error).toBe("offline")
  expect(vi.getTimerCount()).toBe(0)
  box.stop()
})

test("an internal event is unavailable on the public runtime even to untyped callers", () => {
  const box = actor(search, {
    onOutput: () => {},
    tasks: { fetch: () => new Promise<readonly string[]>(() => {}) },
  })
  box.attempt(query("A"))
  // @ts-expect-error a network reply belongs to a live scope
  expect(() => box.attempt({ _tag: "fetch.done", value: ["forged"] })).toThrow(
    'Internal event "fetch.done"',
  )
  expect(box.get()._tag).toBe("loading")
})

const reader = machine({
  initial: "off",
  states: {
    off: { open: "loading" },
    loading: { loaded: "reading", close: "off" },
    reading: { close: "off", next: "reading" },
  },
})

test("untyped watches can return null or plain objects without breaking cleanup", async () => {
  const errors: unknown[] = []
  const events: string[] = []
  const model = machine("off", {
    off: { open: "loading" },
    loading: {
      close: "off",
      w1: watch({}),
      w2: watch({}),
      w3: watch({}),
      w4: watch({}),
      load: watch({ each: "reading" }),
    },
    reading: { close: "off" },
  })
  const app = actor(
    record(model, ({ event }) => events.push(event._tag)),
    {
      onError: (cause) => errors.push(cause),

      watch: {
        w1: (() => null) as unknown as () => void,
        w2: (async () => null) as unknown as () => void,
        w3: (() => ({})) as unknown as () => void,
        w4: (async () => ({})) as unknown as () => void,
        load: async (_, { push }) => {
          push()
        },
      },
    },
  ).start()
  app.attempt("open")
  await waitFor(app, "reading")
  expect(events).toEqual(["open", "load.each"])
  expect(errors).toEqual([])
  app.stop()
})

test("shared work lives across selected states, including synchronous replies", () => {
  const sockets: AbortSignal[] = []
  const active = group(
    {
      loading: { load: watch({ each: "reading" }), close: "off" },
      reading: { close: "off", next: "reading" },
    },
    { socket: watch({}) },
  )
  const sharedReader = machine("off", { off: { open: "loading" }, ...active.states })
  const app = actor(sharedReader, {
    watch: {
      load: (_, { push }) => {
        push()
      },
      socket(current, { signal, get }) {
        expectTypeOf(current._tag).toEqualTypeOf<"loading" | "reading">()
        expectTypeOf(get()._tag).toEqualTypeOf<"loading" | "reading">()
        sockets.push(signal)
      },
    },
  })
  const stop = app.subscribe(() => {})
  app.attempt("open")
  expect(app.get()._tag).toBe("reading")
  app.attempt("next")
  expect(sockets.map((s) => s.aborted)).toEqual([false])
  app.attempt("close")
  app.attempt("open")
  stop()
  const stopAgain = app.subscribe(() => {})
  expect(sockets.map((s) => s.aborted)).toEqual([true, true, false])
  stopAgain()
})

test("a queued watch event is dropped if an earlier event cancels its visit", () => {
  const events: string[] = []
  const model = machine("off", {
    off: { open: "loading" },
    loading: {
      feed: watch<"close" | "loaded">()({ match: { close: "off", loaded: "reading" } }),
    },
    reading: {},
  })
  const app = actor(
    record(model, ({ event }) => events.push(event._tag)),
    {
      watch: {
        feed: (_, { push }) => {
          push("close")
          push("loaded")
        },
      },
    },
  ).start()
  app.attempt("open")
  expect(app.get()._tag).toBe("off")
  expect(events).toEqual(["open", "feed.each"])
  app.stop()
})

test("stopping clears old sends and preserves each send after a synchronous restart", () => {
  const model = machine("ready", {
    ready: {
      refresh: stay(() => ({})),
      old: "wrong",
      tick: stay(() => ({})),
    },
    wrong: {},
  })
  const seen: string[] = []
  const tick = { _tag: "tick" } as const
  const app = actor(
    record(model, ({ event }) => {
      seen.push(event._tag)
      if (event._tag !== "refresh") return
      app.attempt("old")
      app.stop()
      app.start()
      app.attempt(tick)
      app.attempt(tick)
    }),
    {},
  ).start()
  app.attempt("refresh")
  expect(seen).toEqual(["refresh", "tick", "tick"])
  expect(app.get()).toEqual({ _tag: "ready" })
  app.stop()
})

test("one transition delivers all outputs after subscribers and before reentrant events", () => {
  const fsm = machine<{
    state: Cases<{ idle: void; busy: void }>
    event: Cases<{ start: void; end: void }>
  }>()({
    initial: "idle",
    states: {
      idle: { start: to("busy", () => emit({}, [{ _tag: "first" }, { _tag: "last" }])) },
      busy: { end: "idle" },
    },
  })
  const pure = fsm.step("idle", "start")
  expect(structuredClone(pure)).toStrictEqual({
    _tag: "accepted",
    kind: "enter",
    state: { _tag: "busy" },
    outputs: [{ _tag: "first" }, { _tag: "last" }],
  })
  const order: string[] = []
  const app = actor(
    record(fsm, ({ event }) => order.push(event._tag)),
    {
      onOutput: (item) =>
        matchOutput(item, {
          first: () => {
            order.push("first")
            app.attempt("end")
          },
          last: () => order.push("last"),
        }),
    },
  )
  app.subscribe((state) => order.push(state._tag))
  app.attempt("start")
  expect(order).toEqual(["start", "busy", "first", "last", "end", "idle"])
})

test.each(["listener", "first"])(
  "stopping during %s cancels only the pending outputs of this commit",
  (stage) => {
    const model = machine("ready", {
      ready: { save: stay(() => emit({}, [{ _tag: "first" }, { _tag: "second" }])) },
    })
    const outputs: string[] = []
    let stopped = false
    function stop(at: string) {
      if (at !== stage || stopped) return
      stopped = true
      app.stop()
      app.start()
    }
    const app = actor(model, {
      onOutput(item) {
        outputs.push(item._tag)
        stop(item._tag)
      },
    })
    app.subscribe(() => stop("listener"))
    app.attempt("save")
    const delivered = stage === "first" ? ["first"] : []
    expect(outputs).toEqual(delivered)
    app.attempt("save")
    expect(outputs).toEqual([...delivered, "first", "second"])
    app.stop()
  },
)

test("waiters see intermediate states, resolve immediately or reject without becoming subscribers", async () => {
  const model = machine("off", {
    off: { open: "loading" },
    loading: { load: watch({ each: "reading" }), close: "off" },
    reading: { close: "off", next: "reading" },
  })
  const app = actor(model, {
    watch: {
      load: (_, { push }) => {
        push()
      },
    },
  })
  const future = waitFor(app, "reading")
  app.attempt("open")
  expect(await waitFor(app, "loading")).toEqual({ _tag: "loading" })
  app.start()
  expect(await future).toEqual({ _tag: "reading" })
  const cancel = new AbortController()
  const pending = waitFor(app, { tag: "off", signal: cancel.signal })
  cancel.abort("closed")
  await expect(pending).rejects.toBe("closed")
  await expect(waitFor(app, { tag: "reading", signal: cancel.signal })).rejects.toBe("closed")
  const stopped = waitFor(app, "off")
  app.stop()
  await expect(stopped).rejects.toBeInstanceOf(Stopped)
  app.attempt("close")
  app.start()
  app.attempt("open")
  expect(app.get()._tag).toBe("reading")
  app.stop()
})

test("long timers are chunked, Infinity is disabled and bad work reports a defect once", () => {
  vi.useFakeTimers()
  const errors: unknown[] = []
  const model = machine("off", {
    off: { open: "loading" },
    loading: {
      feed: watch<"close" | "loaded">()({ match: { close: "off", loaded: "reading" } }),
    },
    reading: {},
  })
  const app = actor(model, {
    onError: (cause) => errors.push(cause),
    watch: {
      feed: (_, { after }) => {
        after(Infinity, "close")
        after(2 ** 31 + 2, "loaded")
        after(-1, "close")
      },
    },
  }).start()
  app.attempt("open")
  expect(errors).toHaveLength(1)
  expect(errors[0]).toBeInstanceOf(RangeError)
  vi.advanceTimersByTime(2 ** 31 + 1)
  expect(app.get()._tag).toBe("loading")
  vi.advanceTimersByTime(1)
  expect(app.get()._tag).toBe("reading")
  expect(vi.getTimerCount()).toBe(0)
  app.stop()
})

const syncSearch = machine("idle", {
  idle: {
    search: to("loading", (_, { query }: { query: string }) => {
      const text = query.trim()
      return text ? { query: text } : refuse("empty")
    }),
  },
  loading: state<{ query: string }>()({
    fetch: watch<readonly string[]>()({
      each: to("ready", ({ query }, hits) => emit({ query, hits }, { _tag: "record", query })),
    }),
  }),
  ready: state<{ query: string; hits: readonly string[] }>()({}),
})

test("an observer defect does not swallow the next listener, an output or a work startup", () => {
  const errors: unknown[] = []
  const seen: string[] = []
  const app = actor(syncSearch, {
    onError: (e) => errors.push(e),
    onOutput: (item) => seen.push(item.query),
    watch: {
      fetch: (_, { push }) => {
        push(["river"])
      },
    },
  })
  app.subscribe(() => {
    throw new Error("observer")
  })
  app.subscribe((s) => seen.push(s._tag))
  app.attempt(query("water"))
  expect(errors).toHaveLength(2)
  expect(seen).toEqual(["loading", "ready", "water"])
  app.stop()
})

test("synchronous feedback has a hard boundary and leaves no mail for the next send", () => {
  const app = actor(reader, { maxSteps: 8 })
  const stop = app.subscribe((state) => {
    if (state._tag === "reading") app.attempt("next")
  })
  app.attempt("open")
  expect(() => app.attempt("loaded")).toThrow("exceeded 8 synchronous steps")
  stop()
  const seen: string[] = []
  app.subscribe((s) => seen.push(s._tag))
  app.attempt("close")
  expect(seen).toEqual(["off"])
})

test("a stopped actor can restart inside an abort listener without inheriting older work", () => {
  const visits: AbortSignal[] = []
  const model = machine("off", {
    off: { first: watch({}), second: watch({}) },
  })
  const app = actor(model, {
    watch: {
      first: (_, { signal }) => {
        visits.push(signal)
        if (visits.length === 1) signal.addEventListener("abort", () => app.start())
      },
      second: (_, { signal }) => {
        visits.push(signal)
      },
    },
  })
  app.start()
  app.stop()
  expect(visits.map((v) => v.aborted)).toEqual([true, true, false, false])
  app.stop()
  expect(visits.every((v) => v.aborted)).toBe(true)
})

test("late async setup still releases resources and a newer visit keeps its subscription", async () => {
  const ready = Promise.withResolvers<() => void>()
  const released = Promise.withResolvers<void>()
  let visits = 0
  let retained = 0
  const model = machine("off", {
    off: { open: "loading" },
    loading: { close: "off", feed: watch({}) },
  })
  const app = actor(model, {
    watch: {
      feed: () => {
        if (++visits === 1) return ready.promise
        retained++
        return () => {
          retained--
        }
      },
    },
  }).start()
  app.attempt("open")
  app.attempt("close")
  app.attempt("open")
  ready.resolve(() => released.resolve())
  await released.promise
  expect(retained).toBe(1)
  app.stop()
  expect(retained).toBe(0)
})

test("async observer rejections reach the defect handler without undoing a commit", async () => {
  const error = new Error("storage")
  const reported = Promise.withResolvers<unknown>()
  const app = actor(reader, {
    onError: reported.resolve,
  })
  app.subscribe(async () => {
    throw error
  })
  app.attempt("open")
  expect(await reported.promise).toBe(error)
  expect(app.get()._tag).toBe("loading")
})

test("failed startup unwinds earlier workers and allows another start", () => {
  let mounted = 0
  let fail = true
  const model = machine("off", {
    off: {
      first: watch({}),
      second: watch({
        key: () => {
          if (fail) throw new Error("no key")
          return 1
        },
      }),
    },
  })
  const app = actor(model, {
    watch: {
      first: () => {
        mounted++
        return () => {
          mounted--
        }
      },
      second: () => {},
    },
  })
  expect(() => app.start()).toThrow("no key")
  expect(mounted).toBe(0)
  fail = false
  app.start().start()
  expect(mounted).toBe(1)
  app.stop()
  expect(mounted).toBe(0)
})

test("a public method belongs to one visit and survives a progress update", async () => {
  const { box, calls } = session()
  const start = box.at("idle")!.search
  expect(box.at("loading")).toBeUndefined()
  const first = start({ query: "A" })
  expect(box.get()).toMatchObject({ _tag: "loading", query: "A" })
  const buttons = box.at("loading")!
  expect(Object.keys(buttons).sort()).toEqual(["cancel", "search"])
  calls[0]!.progress(1)
  const second = buttons.search({ query: "B" })
  expect(await first).toEqual({ fetch: { _tag: "cancelled" } })
  expect(buttons.cancel()).toEqual({ _tag: "stale" })
  expect(box.get()).toMatchObject({ _tag: "loading", query: "B" })
  const cancel = box.at("loading")!.cancel
  box.stop()
  expect(await second).toEqual({ fetch: { _tag: "stopped" } })
  expect(cancel()).toEqual({ _tag: "stale" })
})

test("re-entry discards queued clicks and old callbacks even at an identical tag", () => {
  const pager = machine("ready", {
    ready: { refresh: "ready", close: "closed", track: watch({}) },
    closed: {},
  })
  const signals: AbortSignal[] = []
  const page = actor(pager, {
    watch: {
      track: (_, { signal }) => {
        signals.push(signal)
      },
    },
  })
  let first = true
  page.subscribe(() => {
    if (!first) return
    first = false
    const { refresh, close } = page.at("ready")!
    refresh()
    close()
  })
  const { refresh, close } = page.at("ready")!
  refresh()
  expect(close()).toEqual({ _tag: "stale" })
  expect(page.get()).toEqual({ _tag: "ready" })
  expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
  page.stop()
})

test("the public action returns its typed refusal or result, even if work replies immediately", async () => {
  const box = actor(search, {
    onOutput: () => {},
    tasks: { fetch: async () => ["Paris"] },
  }).start()
  expectTypeOf(box).toEqualTypeOf<ActorOf<typeof search>>()
  const submit = box.at("idle")!.search
  const { fetch: refused } = await submit({ query: " " })
  if (refused._tag !== "refused") throw Error(refused._tag)
  expectTypeOf(refused.reason).toEqualTypeOf<"empty" | "pending">()
  expect(refused.reason).toBe("empty")
  const task = submit({ query: "Paris" })
  expect(box.get()).toMatchObject({ _tag: "loading", query: "Paris" })
  expect(box.attempt("retry")).toEqual({ _tag: "ignored" })
  const { fetch: step } = await task
  if (step._tag !== "done") throw Error(step._tag)
  expectTypeOf(step.value).toEqualTypeOf<readonly string[]>()
  expect(step.value).toEqual(["Paris"])
  box.stop()
})

test("direct reducer errors reach the sender, queued failures leave later messages intact", () => {
  const bug = new Error("bad message")
  const flow = machine<{
    state: Cases<{ idle: void; busy: void }>
    event: Cases<{ start: void; bad: void; finish: void }>
  }>()({
    initial: "idle",
    states: {
      idle: { start: "busy" },
      busy: {
        bad: to("idle", () => {
          throw bug
        }),
        finish: "idle",
      },
    },
  })
  const errors: unknown[] = []
  const runner = actor(flow, { onError: (cause) => errors.push(cause) })
  runner.attempt("start")
  expect(() => runner.attempt("bad")).toThrow(bug)
  expect(runner.get()._tag).toBe("busy")
  runner.attempt("finish")
  const responses: string[] = []
  runner.subscribe((s) => {
    if (s._tag === "busy") {
      responses.push(runner.at("busy")!.bad()._tag)
      responses.push(runner.attempt("finish")._tag)
    }
  })
  expect(runner.attempt("start")).toMatchObject({ _tag: "accepted", state: { _tag: "busy" } })
  expect(responses).toEqual(["queued", "queued"])
  expect(runner.get()._tag).toBe("idle")
  expect(errors).toEqual([bug])
  runner.stop()
})

test("an update replaces only the keyed subscription and drops messages from its old source", () => {
  const rooms = machine(
    { _tag: "online", room: "one", message: "" },
    {
      online: state<{ room: string; message: string }>()({
        switch: stay((_, { room }: { room: string }) => ({ room, message: "" })),
        session: watch({}),
        socket: watch<string>()({
          key: ({ room }) => room,
          each: stay(({ room }, message) => ({ room, message })),
        }),
      }),
    },
  )
  const sockets: { signal: AbortSignal; receive: (message: string) => void }[] = []
  const sessions: AbortSignal[] = []
  const chat = actor(rooms, {
    watch: {
      session: (_, { signal }) => {
        sessions.push(signal)
      },
      socket: (_, { signal, push }) => {
        sockets.push({ signal, receive: push })
      },
    },
  }).start()
  sockets[0]!.receive("first")
  expect(chat.get().message).toBe("first")
  const change = chat.at("online")!.switch
  change({ room: "two" })
  sockets[1]!.receive("second")
  sockets[0]!.receive("late")
  expect(chat.get()).toEqual({ _tag: "online", room: "two", message: "second" })
  expect(sockets.map((socket) => socket.signal.aborted)).toEqual([true, false])
  expect(sessions.map((s) => s.aborted)).toEqual([false])
  chat.stop()
  expect(sessions[0]?.aborted).toBe(true)
})

test("a cleanup cannot read the next state through an outgoing sibling's narrowed scope", () => {
  let read: () => string = () => "not started"
  const outcomes: unknown[] = []
  const model = machine("off", {
    off: { open: "loading" },
    loading: { close: "off", cleaner: watch({}), reader: watch({}) },
  })
  const app = actor(model, {
    watch: {
      cleaner: () => () => {
        try {
          outcomes.push(read())
        } catch (cause) {
          outcomes.push(cause)
        }
      },
      reader: (_, { get }) => {
        read = () => get()._tag
      },
    },
  }).start()
  app.attempt("open")
  expect(read()).toBe("loading")
  app.attempt("close")
  expect(outcomes).toMatchObject([{ name: "AbortError" }])
  app.stop()
})

test("keyed membership validation throws before watches start", () => {
  const started: string[] = []
  const model = machine("off", {
    off: {
      plain: watch({}),
      items: watch()(() => [NaN], {}),
    },
  })
  const app = actor(model, {
    watch: {
      plain: () => {
        started.push("watch")
      },
      items: () => {
        started.push("each")
      },
    },
  })
  expect(() => app.start()).toThrow(/Work keys/)
  expect(started).toEqual([])
})

test("a throwing custom clock cancellation does not interrupt sibling cleanup, subscribers or entry work", async () => {
  const m = machine("a", {
    a: { go: "b", timeout: after(100, "b"), trackA: watch({}) },
    b: { trackB: watch({}) },
  })
  const events: string[] = []
  const reported = Promise.withResolvers<unknown>()
  const previous = process.listeners("uncaughtException")
  process.removeAllListeners("uncaughtException")
  const capture = (cause: unknown) => {
    reported.resolve(cause)
  }
  process.on("uncaughtException", capture)
  try {
    const app = actor(m, {
      clock: {
        now: 0,
        schedule() {
          return () => {
            events.push("cancel")
            throw new Error("clock cancel failed")
          }
        },
      },
      watch: {
        trackA: (_, { signal }) => {
          signal.addEventListener("abort", () => events.push("worker-abort"))
        },
        trackB: () => {
          events.push("b-start")
        },
      },
    }).start()
    app.subscribe((state) => events.push(`step:${state._tag}`))
    app.attempt("go")
    expect(events).toEqual(["cancel", "worker-abort", "step:b", "b-start"])
    expect(await reported.promise).toMatchObject({ message: "clock cancel failed" })
    app.stop()
  } finally {
    process.removeListener("uncaughtException", capture)
    for (const listener of previous) process.on("uncaughtException", listener)
  }
})

test("watch channel.after preserves non-negative delay validation for NaN, negative, and undefined", () => {
  vi.useFakeTimers()
  const m = machine("a", { a: { tick: watch({ each: "b" }) }, b: {} })
  const errors: unknown[] = []
  const app = actor(m, {
    onError: (cause) => errors.push(cause),
    watch: {
      tick: (_, scope) => {
        expect(() => scope.after(-1)).toThrow(RangeError)
        expect(() => scope.after(Number.NaN)).toThrow(RangeError)
        scope.after(undefined as unknown as number)
      },
    },
  }).start()
  vi.advanceTimersByTime(1)
  expect(errors).toEqual([])
  expect(app.get()._tag).toBe("b")
  app.stop()
})

test("a broken error reporter cannot interrupt a commit or suppress entry work", () => {
  vi.useFakeTimers({ toFake: ["queueMicrotask"] })
  const seen: string[] = []
  const failure = Error("reporter failed")
  const app = actor(syncSearch, {
    onError() {
      throw failure
    },
    onOutput: (item) => seen.push(item.query),
    watch: {
      fetch: (_, { push }) => {
        push(["river"])
      },
    },
  })
  app.subscribe((s) => {
    if (s._tag === "loading") throw Error("observer")
  })
  app.subscribe((s) => seen.push(s._tag))
  app.attempt(query("water"))
  expect(seen).toEqual(["loading", "ready", "water"])
  expect(() => vi.runAllTicks()).toThrow(failure)
  app.stop()
})

test("keyed watches reject options that would silently change a single subscription", () => {
  for (const option of [{ input: "revision" }, { key: () => 1 }, { match: { ready: "end" } }])
    expect(() => watch(() => ["a"], option as never)).toThrow(/keyed watch/i)
})

test("a watch narrows a record with multiple possible tags before running its mapper", () => {
  const panel = machine("open", {
    open: {
      feed: watch<{ _tag: "add" | "remove"; count: number }>()({
        match: {
          add: to("added", (_, notice) => ({ kind: notice._tag, count: notice.count })),
          remove: "closed",
        },
      }),
    },
    added: state<{ kind: "add"; count: number }>()({}),
    closed: {},
  })
  const app = actor(panel, {
    watch: { feed: (_, { push }) => push({ _tag: "add", count: 2 }) },
  }).start()
  expect(app.get()).toEqual({ _tag: "added", kind: "add", count: 2 })
  app.stop()
})

test("a throwing watch guard leaves the visit intact for queued and direct sends", () => {
  const error = Error("guard")
  const model = machine("idle", {
    idle: { open: "waiting" },
    waiting: { load: "loading" },
    loading: {
      first: watch({}),
      second: watch({
        when() {
          throw error
        },
      }),
    },
  })
  const errors: unknown[] = []
  const started: string[] = []
  const app = actor(model, {
    onError: (cause) => errors.push(cause),
    watch: {
      first() {
        started.push("first")
      },
      second() {
        started.push("second")
      },
    },
  }).start()
  app.subscribe(() => app.at("waiting")!.load())
  app.at("idle")!.open()
  expect(app.get()).toEqual({ _tag: "waiting" })
  expect(() => app.at("waiting")!.load()).toThrow(error)
  expect(app.get()).toEqual({ _tag: "waiting" })
  expect(errors).toEqual([error])
  expect(started).toEqual([])
  app.stop()
})

test("startup and retention reuse each guard decision for the selected state", () => {
  const seen: number[] = []
  const model = machine(
    { _tag: "open", revision: 0 },
    {
      open: state<{ revision: number }>()({
        update: stay(({ revision }) => ({ revision: revision + 1 })),
        feed: watch({
          key: () => 1,
          when: ({ revision }) => {
            seen.push(revision)
            return revision < 2
          },
        }),
      }),
    },
  )
  const events: string[] = []
  const app = actor(model, {
    watch: {
      feed: () => {
        events.push("start")
        return () => events.push("stop")
      },
    },
  }).start()
  app.at("open")!.update()
  app.at("open")!.update()
  expect(seen).toEqual([0, 1, 2])
  expect(events).toEqual(["start", "stop"])
  app.stop()
})
