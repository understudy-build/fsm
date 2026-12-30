import { getEventListeners } from "node:events"

import { afterEach, expect, expectTypeOf, test, vi } from "vitest"

import { search, searchBox, type Lookup } from "../examples/search.js"
import { watch } from "../src/activities.js"
import { group } from "../src/compose.js"
import { after, actor, machine, refuse, on, data, to, stay, type ActorOf } from "../src/index.js"
import { virtualClock } from "../src/verify.js"
import { emit, match as matchOutput, Stopped, waitFor } from "../src/workflow.js"
import { record } from "./record.js"

afterEach(() => {
  vi.useRealTimers()
})

function session() {
  const calls: (Parameters<Lookup>[1] &
    ReturnType<typeof Promise.withResolvers<readonly string[]>>)[] = []
  const recorded: string[] = []
  const box = searchBox(
    (_, scope) => {
      const call = { ...scope, ...Promise.withResolvers<readonly string[]>() }
      calls.push(call)
      return call.promise
    },
    (query) => recorded.push(query),
  )
  return { box, calls, recorded }
}

test("late replies, progress and errors cannot cross a visit, even with identical data", async () => {
  const { box, calls, recorded } = session()
  box.attempt("search", { query: "A" })
  calls[0]!.progress(1)
  expect(box.can("search", { query: " A " })).toBe(false)
  box.attempt("search", { query: " A " })
  expect(box.get()).toEqual({ state: "loading", data: { query: "A", received: 1 } })
  box.attempt("search", { query: "B" })
  box.attempt("cancel")
  box.attempt("search", { query: "A" })
  expect(calls.map((c) => c.signal.aborted)).toEqual([true, true, false])
  calls[0]!.progress(100)
  calls[0]!.resolve(["stale"])
  calls[1]!.reject(new Error("late"))
  const ready = waitFor(box, "ready")
  calls[2]!.resolve(["fresh"])
  expect(await ready).toEqual({ state: "ready", data: { query: "A", hits: ["fresh"] } })
  expect(recorded).toEqual(["A"])
  expect(calls[2]!.signal.aborted).toBe(true)
  box.stop()
})

test("a timeout stays anchored during progress, releases the request and permits retry", async () => {
  vi.useFakeTimers()
  const { box, calls } = session()
  expect(box.can("search", { query: "  " })).toBe(false)
  box.attempt("search", { query: "ocean" })
  vi.advanceTimersByTime(4999)
  calls[0]!.progress(2)
  vi.advanceTimersByTime(1)
  expect(box.get()).toEqual({ state: "failed", data: { query: "ocean", error: "timeout" } })
  expect(calls[0]!.signal.aborted).toBe(true)
  box.attempt("retry")
  calls[1]!.reject(new Error("network"))
  expect((await waitFor(box, "failed")).data.error).toBe("offline")
  expect(vi.getTimerCount()).toBe(0)
  box.stop()
})

test("an internal event is unavailable on the public runtime even to untyped callers", () => {
  const box = actor(search, {
    onOutput: () => {},
    tasks: { fetch: () => new Promise<readonly string[]>(() => {}) },
  })
  box.attempt("search", { query: "A" })
  // @ts-expect-error a network reply belongs to a live scope
  expect(() => box.attempt("fetch.done", { value: ["forged"] })).toThrow(
    'Internal event "fetch.done"',
  )
  expect(box.get().state).toBe("loading")
})

const reader = machine({
  initial: "off",
  states: {
    off: { open: "loading" },
    loading: { loaded: "reading", close: "off" },
    reading: { close: "off", next: to("reading") },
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
    record(model, ({ event }) => events.push(event.type)),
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
  )
  app.attempt("open")
  await waitFor(app, "reading")
  expect(events).toEqual(["open", "load.each"])
  expect(errors).toEqual([])
  app.stop()
})

test("shared work lives across selected states, including synchronous replies", () => {
  const sockets: AbortSignal[] = []
  const sharedReader = machine("off", {
    off: { open: "loading" },
    active: group(
      {
        loading: { load: watch({ each: "reading" }), close: "off" },
        reading: { close: "off", next: to("reading") },
      },
      { socket: watch({}) },
    ),
  })
  const app = actor(sharedReader, {
    run: "observed",
    watch: {
      load: (_, { push }) => {
        push()
      },
      socket(_, { signal }) {
        sockets.push(signal)
      },
    },
  })
  const stop = app.subscribe(() => {})
  app.attempt("open")
  expect(app.get().state).toBe("reading")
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
    record(model, ({ event }) => events.push(event.type)),
    {
      watch: {
        feed: (_, { push }) => {
          push("close")
          push("loaded")
        },
      },
    },
  )
  app.attempt("open")
  expect(app.get().state).toBe("off")
  expect(events).toEqual(["open", "feed.each"])
  app.stop()
})

test("stopping is final: it drops queued sends, refuses later ones and keeps the last state", () => {
  const model = machine("ready", { ready: { refresh: stay(() => {}), old: "wrong" }, wrong: {} })
  const seen: string[] = []
  const app = actor(
    record(model, ({ event }) => {
      seen.push(event.type)
      if (event.type !== "refresh") return
      app.attempt("old")
      app.stop()
      expect(app.attempt("old")).toEqual({ status: "stale" })
    }),
    {},
  )
  app.attempt("refresh")
  expect(app.attempt("old")).toEqual({ status: "stale" })
  app.subscribe(() => seen.push("late"))()
  expect(app.view.send.old!()).toEqual({ status: "stale" })
  expect(seen).toEqual(["refresh"])
  expect(app.get()).toEqual({ state: "ready" })
})

test("one transition delivers all outputs after subscribers and before reentrant events", () => {
  const fsm = machine<{ state: { idle: void; busy: void }; event: { start: void; end: void } }>()({
    initial: "idle",
    states: {
      idle: { start: to("busy", () => emit(undefined, { type: "first" }, { type: "last" })) },
      busy: { end: "idle" },
    },
  })
  const pure = fsm.step("idle", "start")
  expect(structuredClone(pure)).toStrictEqual({
    status: "accepted",
    kind: "enter",
    state: "busy",
    outputs: [{ type: "first" }, { type: "last" }],
  })
  const order: string[] = []
  const app = actor(
    record(fsm, ({ event }) => order.push(event.type)),
    {
      onOutput: (item) =>
        matchOutput(item, {
          by: "type",
          match: {
            first: () => {
              order.push("first")
              app.attempt("end")
            },
            last: () => order.push("last"),
          },
        }),
    },
  )
  app.subscribe((state) => order.push(state.state))
  app.attempt("start")
  expect(order).toEqual(["start", "busy", "first", "last", "end", "idle"])
})

test.each(["listener", "first"])(
  "stopping during %s drops the pending outputs of this commit",
  (stage) => {
    const model = machine("ready", {
      ready: { save: stay(() => emit(undefined, { type: "first" }, { type: "second" })) },
    })
    const outputs: string[] = []
    function stop(at: string) {
      if (at === stage) app.stop()
    }
    const app = actor(model, {
      onOutput(item) {
        outputs.push(item.type)
        stop(item.type)
      },
    })
    app.subscribe(() => stop("listener"))
    app.attempt("save")
    expect(outputs).toEqual(stage === "first" ? ["first"] : [])
  },
)

test("waiters see intermediate states, resolve immediately or reject without becoming subscribers", async () => {
  const model = machine("off", {
    off: { open: "loading" },
    loading: { load: watch({ each: "reading" }), close: "off" },
    reading: { close: "off", next: to("reading") },
  })
  const app = actor(model, {
    run: "observed",
    watch: {
      load: (_, { push }) => {
        push()
      },
    },
  })
  const future = waitFor(app, "reading")
  app.attempt("open")
  expect(await waitFor(app, "loading")).toEqual({ state: "loading" })
  const leave = app.subscribe(() => {})
  expect(await future).toEqual({ state: "reading" })
  const cancel = new AbortController()
  const pending = waitFor(app, { state: "off", signal: cancel.signal })
  cancel.abort("closed")
  await expect(pending).rejects.toBe("closed")
  await expect(waitFor(app, { state: "reading", signal: cancel.signal })).rejects.toBe("closed")
  const stopped = waitFor(app, "off")
  app.stop()
  await expect(stopped).rejects.toBeInstanceOf(Stopped)
  leave()
  expect(await waitFor(app, "reading")).toEqual({ state: "reading" })
  await expect(waitFor(app, "off")).rejects.toBeInstanceOf(Stopped)
})

test.each(["reached", "stopped"])(
  "a wait leaves nothing on the signal of its caller: %s",
  async (end) => {
    const app = actor(machine("off", { off: { toggle: "on" }, on: {} }))
    const { signal } = new AbortController()
    const waiting = waitFor(app, { state: "on", signal })
    expect(getEventListeners(signal, "abort")).toHaveLength(1)
    if (end === "reached") app.attempt("toggle")
    else app.stop()
    await Promise.allSettled([waiting])
    expect(getEventListeners(signal, "abort")).toHaveLength(0)
    app.stop()
  },
)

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
  })
  app.attempt("open")
  expect(errors).toHaveLength(1)
  expect(errors[0]).toBeInstanceOf(RangeError)
  vi.advanceTimersByTime(2 ** 31 + 1)
  expect(app.get().state).toBe("loading")
  vi.advanceTimersByTime(1)
  expect(app.get().state).toBe("reading")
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
  loading: on(data<{ query: string }>, {
    fetch: watch<readonly string[]>()({
      each: to("ready", ({ query }, hits) => emit({ query, hits }, { type: "record", query })),
    }),
  }),
  ready: data<{ query: string; hits: readonly string[] }>,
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
  app.subscribe((s) => seen.push(s.state))
  app.attempt("search", { query: "water" })
  expect(errors).toHaveLength(2)
  expect(seen).toEqual(["loading", "ready", "water"])
  app.stop()
})

test("synchronous feedback has a hard boundary and leaves no mail for the next send", () => {
  const app = actor(reader, { maxSteps: 8 })
  const stop = app.subscribe((state) => {
    if (state.state === "reading") app.attempt("next")
  })
  app.attempt("open")
  expect(() => app.attempt("loaded")).toThrow("exceeded 8 synchronous steps")
  stop()
  const seen: string[] = []
  app.subscribe((s) => seen.push(s.state))
  app.attempt("close")
  expect(seen).toEqual(["off"])
})

test("feedback that a timer or a source starts goes to onError instead of the host", () => {
  const model = machine("off", {
    off: { feed: watch<void>()({ each: "on" }), wake: after(5, "on") },
    on: { tick: stay() },
  })
  const clock = virtualClock()
  const errors: unknown[] = []
  const run = (feed: (push: () => void) => void) => {
    const app = actor(model, {
      clock,
      maxSteps: 8,
      onError: (cause) => errors.push(cause),
      watch: { feed: (_, { push }) => feed(push) },
    })
    app.subscribe(() => app.attempt("tick"))
    return app
  }
  const timed = run(() => {})
  clock.advance(5)
  expect(errors).toEqual([expect.objectContaining({ name: "FeedbackLoop", limit: 8 })])
  let push = () => {}
  const fed = run((send) => (push = send))
  push()
  expect(errors).toHaveLength(2)
  expect([timed.get().state, fed.get().state]).toEqual(["on", "on"])
  timed.stop()
  fed.stop()
})

test("a wait settles when the actor stops while the commit cleans up", async () => {
  const model = machine("idle", {
    idle: { listen: watch({}), go: "busy" },
    busy: { finish: "done" },
    done: {},
  })
  const app = actor(model, {
    watch: {
      listen: (_, { signal }) => signal.addEventListener("abort", () => app.stop()),
    },
  })
  const step = app.view.send.go!()
  expect(step.status).toBe("accepted")
  expect(await waitFor(step, "done")).toEqual({ status: "stopped" })
})

test("a reader can return inside an abort listener without inheriting older work", () => {
  const visits: AbortSignal[] = []
  const model = machine("off", {
    off: { first: watch({}), second: watch({}) },
  })
  const app = actor(model, {
    run: "observed",
    watch: {
      first: (_, { signal }) => {
        visits.push(signal)
        if (visits.length === 1) signal.addEventListener("abort", () => app.subscribe(() => {}))
      },
      second: (_, { signal }) => {
        visits.push(signal)
      },
    },
  })
  app.subscribe(() => {})()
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
  })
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
  // oxlint-disable-next-line typescript/no-misused-promises
  app.subscribe(async () => {
    throw error
  })
  app.attempt("open")
  expect(await reported.promise).toBe(error)
  expect(app.get().state).toBe("loading")
})

test("failed startup unwinds earlier workers and allows another reader", () => {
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
    run: "observed",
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
  const start = () => app.subscribe(() => {})
  expect(start).toThrow("no key")
  expect(mounted).toBe(0)
  fail = false
  start()
  expect(mounted).toBe(1)
  app.stop()
  expect(mounted).toBe(0)
})

test("a public method belongs to one visit and survives a progress update", async () => {
  const { box, calls } = session()
  const start = box.view.send.search!
  expect(box.view.is("loading")).toBe(false)
  const first = start({ query: "A" })
  expect(box.get()).toMatchObject({ state: "loading", data: { query: "A" } })
  const buttons = box.view.send
  expect(Object.keys(buttons).sort()).toEqual(["cancel", "search"])
  calls[0]!.progress(1)
  const second = buttons.search!({ query: "B" })
  expect(await first.settled).toEqual({ fetch: { status: "cancelled" } })
  expect(buttons.cancel!()).toEqual({ status: "stale" })
  expect(box.get()).toMatchObject({ state: "loading", data: { query: "B" } })
  const cancel = box.view.send.cancel!
  box.stop()
  expect(await second.settled).toEqual({ fetch: { status: "stopped" } })
  expect(cancel()).toEqual({ status: "stale" })
})

test("re-entry discards queued clicks and old callbacks even at an identical tag", () => {
  const pager = machine("ready", {
    ready: { refresh: to("ready"), close: "closed", track: watch({}) },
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
    const { refresh, close } = page.view.send
    refresh!()
    close!()
  })
  const { refresh, close } = page.view.send
  refresh!()
  expect(close!()).toEqual({ status: "stale" })
  expect(page.get()).toEqual({ state: "ready" })
  expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
  page.stop()
})

test("the public action returns its typed refusal or result, even if work replies immediately", async () => {
  const box = actor(search, {
    onOutput: () => {},
    tasks: { fetch: async () => ["Paris"] },
  })
  expectTypeOf(box).toEqualTypeOf<ActorOf<typeof search>>()
  const submit = box.view.send.search!
  const { fetch: refused } = await submit({ query: " " }).settled
  if (refused.status !== "refused") throw Error(refused.status)
  expectTypeOf(refused.reason).toEqualTypeOf<"empty" | "pending">()
  expect(refused.reason).toBe("empty")
  const task = submit({ query: "Paris" })
  expect(box.get()).toMatchObject({ state: "loading", data: { query: "Paris" } })
  expect(box.attempt("retry")).toEqual({ status: "ignored" })
  const { fetch: step } = await task.settled
  if (step.status !== "done") throw Error(step.status)
  expectTypeOf(step.value).toEqualTypeOf<readonly string[]>()
  expect(step.value).toEqual(["Paris"])
  box.stop()
})

test("direct reducer errors reach the sender, queued failures leave later messages intact", () => {
  const bug = new Error("bad message")
  const flow = machine<{
    state: { idle: void; busy: void }
    event: { start: void; bad: void; finish: void }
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
  expect(runner.get().state).toBe("busy")
  runner.attempt("finish")
  const responses: string[] = []
  runner.subscribe((s) => {
    if (s.state === "busy") {
      responses.push(runner.view.send.bad!().status)
      responses.push(runner.attempt("finish").status)
    }
  })
  expect(runner.attempt("start")).toMatchObject({ status: "accepted", state: "busy" })
  expect(responses).toEqual(["queued", "queued"])
  expect(runner.get().state).toBe("idle")
  expect(errors).toEqual([bug])
  runner.stop()
})

test("an update replaces only the keyed subscription and drops messages from its old source", () => {
  const rooms = machine(
    { state: "online", data: { room: "one", message: "" } },
    {
      online: on(data<{ room: string; message: string }>, {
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
  })
  sockets[0]!.receive("first")
  expect(chat.get().data.message).toBe("first")
  const change = chat.view.send.switch!
  change({ room: "two" })
  sockets[1]!.receive("second")
  sockets[0]!.receive("late")
  expect(chat.get()).toEqual({ state: "online", data: { room: "two", message: "second" } })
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
    loading: on(data<{ file: string }>, { close: "off", cleaner: watch({}), reader: watch({}) }),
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
        read = () => get().file
      },
    },
  })
  app.attempt("open", { file: "a.txt" })
  expect(read()).toBe("a.txt")
  app.attempt("close")
  expect(outcomes).toMatchObject([{ name: "AbortError" }])
  app.stop()
})

test("a keyed watch opens one source for 0 and -0, and gives it 0", () => {
  const model = machine("on", { on: { rows: watch()(() => [0, -0], {}) } })
  const ids: number[] = []
  const app = actor(model, { watch: { rows: (id) => void ids.push(id) } })
  expect(ids).toEqual([0])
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
  const start = () =>
    actor(model, {
      watch: {
        plain: () => {
          started.push("watch")
        },
        items: () => {
          started.push("each")
        },
      },
    })
  expect(start).toThrow(/Work keys/)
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
    })
    app.subscribe((state) => events.push(`step:${state.state}`))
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
  })
  vi.advanceTimersByTime(1)
  expect(errors).toEqual([])
  expect(app.get().state).toBe("b")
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
    if (s.state === "loading") throw Error("observer")
  })
  app.subscribe((s) => seen.push(s.state))
  app.attempt("search", { query: "water" })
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
      feed: watch<{ type: "add" | "remove"; count: number }>()({
        by: "type",
        match: {
          add: to("added", (_, notice) => ({ kind: notice.type, count: notice.count })),
          remove: "closed",
        },
      }),
    },
    added: data<{ kind: "add"; count: number }>,
    closed: {},
  })
  const app = actor(panel, {
    watch: { feed: (_, { push }) => push({ type: "add", count: 2 }) },
  })
  expect(app.get()).toEqual({ state: "added", data: { kind: "add", count: 2 } })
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
  })
  app.subscribe(() => app.view.send.load!())
  app.view.send.open!()
  expect(app.get()).toEqual({ state: "waiting" })
  expect(() => app.view.send.load!()).toThrow(error)
  expect(app.get()).toEqual({ state: "waiting" })
  expect(errors).toEqual([error])
  expect(started).toEqual([])
  app.stop()
})

test("startup and retention reuse each guard decision for the selected state", () => {
  const seen: number[] = []
  const model = machine(
    { state: "open", data: { revision: 0 } },
    {
      open: on(data<{ revision: number }>, {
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
  })
  app.view.send.update!()
  app.view.send.update!()
  expect(seen).toEqual([0, 1, 2])
  expect(events).toEqual(["start", "stop"])
  app.stop()
})

test("an error that nobody handles reaches the host, and the actor goes on", () => {
  vi.useFakeTimers({ toFake: ["queueMicrotask"] })
  const app = actor(reader)
  const seen: string[] = []
  const failure = Error("observer")
  app.subscribe(() => {
    throw failure
  })
  app.subscribe(({ state }) => seen.push(state))
  app.attempt("open")
  expect(seen).toEqual(["loading"])
  expect(() => vi.runAllTicks()).toThrow(failure)
  app.stop()
})

test.each(["leaves", "stops the actor"])(
  "a subscriber that %s keeps the later ones from hearing of the same commit",
  (what) => {
    const app = actor(reader)
    const seen: string[] = []
    let leave = () => {}
    app.subscribe(() => (what === "leaves" ? leave() : app.stop()))
    leave = app.subscribe(({ state }) => seen.push(state))
    expect(app.attempt("open")).toMatchObject({ status: "accepted", state: "loading" })
    expect(seen).toEqual([])
    app.stop()
  },
)

test("a send of an ended visit is stale at once, even while another event is being delivered", () => {
  const app = actor(reader)
  const { view } = app
  const steps: unknown[] = []
  app.subscribe(() => steps.push(view.send.open!()))
  app.attempt("open")
  expect(steps).toEqual([{ status: "stale" }])
  app.stop()
})

test.each([0, -1, 1.5, NaN, Infinity])(
  "a limit of %d synchronous steps is rejected",
  (maxSteps) => {
    expect(() => actor(reader, { maxSteps })).toThrow(RangeError)
  },
)
