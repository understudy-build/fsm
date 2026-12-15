import { afterEach, expect, expectTypeOf, test, vi } from "vitest"
import {
  across,
  after,
  keyed,
  on,
  waitFor,
  actor,
  machine,
  emit,
  to,
  stay,
  Stopped,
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
  box.send(query("A"))
  calls[0]!.progress(1)
  expect(box.can(query(" A "))).toBe(false)
  box.send(query(" A "))
  expect(box.get()).toEqual({ _tag: "loading", query: "A", received: 1 })
  box.send(query("B"))
  box.send("cancel")
  box.send(query("A"))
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
  box.send(query("ocean"))
  vi.advanceTimersByTime(4999)
  calls[0]!.progress(2)
  vi.advanceTimersByTime(1)
  expect(box.get()).toEqual({ _tag: "failed", query: "ocean", error: "timeout" })
  expect(calls[0]!.signal.aborted).toBe(true)
  box.send("retry")
  calls[1]!.reject(new Error("network"))
  expect((await waitFor(box, "failed")).error).toBe("offline")
  expect(vi.getTimerCount()).toBe(0)
  box.stop()
})

test("an internal event is unavailable on the public runtime even to untyped callers", () => {
  const box = actor(search, { onOutput: () => {} })
  box.send(query("A"))
  // @ts-expect-error a network reply belongs to a live scope
  expect(() => box.send({ _tag: "found", hits: ["forged"] })).toThrow('Internal event "found"')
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

test("untyped workers can return null without a reply, and plain objects never enter the queue", async () => {
  const errors: unknown[] = []
  const events: string[] = []
  // A contextual void return type can hide the actual JavaScript reply from TypeScript.
  const workers: (() => void)[] = [() => null, async () => null, () => ({}), async () => ({})]
  const app = actor(reader, {
    onError: (cause) => errors.push(cause),
    onStep: ({ event }) => events.push(event._tag),
    watch: across(workers.map((run) => ({ from: ["loading"] as const, run }))),
    work: on({ loading: async () => "loaded" as const }),
  }).start()
  app.send("open")
  await waitFor(app, "reading")
  expect(events).toEqual(["open", "loaded"])
  expect(errors).toEqual([])
  app.stop()
})

test("shared work lives across selected states, including synchronous replies", () => {
  const sockets: AbortSignal[] = []
  const app = actor(reader, {
    work: on({ loading: () => "loaded" }),
    watch: across([
      {
        from: ["loading", "reading"],
        run(state, { signal, get }) {
          expectTypeOf(state._tag).toEqualTypeOf<"loading" | "reading">()
          expectTypeOf(get()._tag).toEqualTypeOf<"loading" | "reading">()
          sockets.push(signal)
        },
      },
    ]),
  })
  const stop = app.subscribe(() => {})
  app.send("open")
  expect(app.get()._tag).toBe("reading")
  app.send("next")
  expect(sockets.map((s) => s.aborted)).toEqual([false])
  app.send("close")
  app.send("open")
  stop()
  const stopAgain = app.subscribe(() => {})
  expect(sockets.map((s) => s.aborted)).toEqual([true, true, false])
  stopAgain()
})

test("a queued worker event is dropped if an earlier event cancels its visit", () => {
  const events: string[] = []
  const app = actor(reader, {
    onStep: ({ event }) => events.push(event._tag),
    work: on({
      loading: (_, { send }) => {
        send("close")
        send("loaded")
      },
    }),
  }).start()
  app.send("open")
  expect(app.get()._tag).toBe("off")
  expect(events).toEqual(["open", "close"])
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
  const app = actor(model, {
    onStep({ event }) {
      seen.push(event._tag)
      if (event._tag !== "refresh") return
      app.send("old")
      app.stop()
      app.start()
      app.send(tick)
      app.send(tick)
    },
  }).start()
  app.send("refresh")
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
  const app = actor(fsm, {
    onStep: ({ event }) => order.push(event._tag),
    onOutput: {
      first: () => {
        order.push("first")
        app.send("end")
      },
      last: () => order.push("last"),
    },
  })
  app.subscribe((state) => order.push(state._tag))
  app.send("start")
  expect(order).toEqual(["start", "busy", "first", "last", "end", "idle"])
})

test.each(["step", "listener", "first"])(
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
      onStep: () => stop("step"),
      onOutput(item) {
        outputs.push(item._tag)
        stop(item._tag)
      },
    })
    app.subscribe(() => stop("listener"))
    app.send("save")
    const delivered = stage === "first" ? ["first"] : []
    expect(outputs).toEqual(delivered)
    app.send("save")
    expect(outputs).toEqual([...delivered, "first", "second"])
    app.stop()
  },
)

test("waiters see intermediate states, resolve immediately or reject without becoming subscribers", async () => {
  const app = actor(reader, { work: on({ loading: () => "loaded" }) })
  const future = waitFor(app, "reading")
  app.send("open")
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
  app.send("close")
  app.start()
  app.send("open")
  expect(app.get()._tag).toBe("reading")
  app.stop()
})

test("long timers are chunked, Infinity is disabled and bad work reports a defect once", () => {
  vi.useFakeTimers()
  const errors: unknown[] = []
  const app = actor(reader, {
    onError: (cause) => errors.push(cause),
    work: on({
      loading: (_, { after }) => {
        after(Infinity, "close")
        after(2 ** 31 + 2, "loaded")
        after(-1, "close")
      },
    }),
  }).start()
  app.send("open")
  expect(errors).toHaveLength(1)
  expect(errors[0]).toBeInstanceOf(RangeError)
  vi.advanceTimersByTime(2 ** 31 + 1)
  expect(app.get()._tag).toBe("loading")
  vi.advanceTimersByTime(1)
  expect(app.get()._tag).toBe("reading")
  expect(vi.getTimerCount()).toBe(0)
  app.stop()
})

test("an observer defect does not swallow the next listener, an output or a work startup", () => {
  const errors: unknown[] = []
  const seen: string[] = []
  const app = actor(search, {
    onError: (e) => errors.push(e),
    onOutput: (item) => seen.push(item.query),
    work: on({ loading: () => ({ _tag: "found", hits: ["river"] }) }),
  })
  app.subscribe(() => {
    throw new Error("observer")
  })
  app.subscribe((state) => seen.push(state._tag))
  app.send(query("water"))
  expect(errors).toHaveLength(2)
  expect(seen).toEqual(["loading", "ready", "water"])
  app.stop()
})

test("synchronous feedback has a hard boundary and leaves no mail for the next send", () => {
  const app = actor(reader, { maxSteps: 8 })
  const stop = app.subscribe((state) => {
    if (state._tag === "reading") app.send("next")
  })
  app.send("open")
  expect(() => app.send("loaded")).toThrow("exceeded 8 synchronous steps")
  stop()
  const seen: string[] = []
  app.subscribe((s) => seen.push(s._tag))
  app.send("close")
  expect(seen).toEqual(["off"])
})

test("a stopped actor can restart inside an abort listener without inheriting older work", () => {
  const visits: AbortSignal[] = []
  const app = actor(reader, {
    watch: across([
      {
        from: ["off"],
        run: (_, { signal }) => {
          visits.push(signal)
          if (visits.length === 1) signal.addEventListener("abort", () => app.start())
        },
      },
    ]),
    work: on({
      off: (_, { signal }) => {
        visits.push(signal)
      },
    }),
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
  const app = actor(reader, {
    work: on({
      loading: () => {
        if (++visits === 1) return ready.promise
        retained++
        return () => {
          retained--
        }
      },
    }),
  }).start()
  app.send("open")
  app.send("close")
  app.send("open")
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
    onStep: async () => {
      throw error
    },
    onError: reported.resolve,
  })
  app.send("open")
  expect(await reported.promise).toBe(error)
  expect(app.get()._tag).toBe("loading")
})

test("failed startup unwinds earlier workers and allows another start", () => {
  let mounted = 0
  let fail = true
  const app = actor(reader, {
    watch: across([
      {
        from: ["off"],
        run: () => {
          mounted++
          return () => {
            mounted--
          }
        },
      },
    ]),
    work: on({
      off: {
        key: () => {
          if (fail) throw new Error("no key")
          return 1
        },
        run: () => {},
      },
    }),
  })
  expect(() => app.start()).toThrow("no key")
  expect(mounted).toBe(0)
  fail = false
  app.start().start()
  expect(mounted).toBe(1)
  app.stop()
  expect(mounted).toBe(0)
})

test("a public method belongs to one visit and survives a progress update", () => {
  const { box, calls } = session()
  const start = box.at("idle")!.search
  expect(box.at("loading")).toBeUndefined()
  expect(start({ query: "A" })).toMatchObject({ _tag: "accepted" })
  const buttons = box.at("loading")!
  expect(Object.keys(buttons).sort()).toEqual(["cancel", "search"])
  calls[0]!.progress(1)
  expect(buttons.search({ query: "B" })).toMatchObject({ _tag: "accepted" })
  expect(buttons.cancel()).toEqual({ _tag: "stale" })
  expect(box.get()).toMatchObject({ _tag: "loading", query: "B" })
  const cancel = box.at("loading")!.cancel
  box.stop()
  expect(cancel()).toEqual({ _tag: "stale" })
})

test("re-entry discards queued clicks and old callbacks even at an identical tag", () => {
  const pager = machine({
    initial: "ready",
    states: { ready: { refresh: "ready", close: "closed" }, closed: {} },
  })
  const signals: AbortSignal[] = []
  const page = actor(pager, {
    work: on({
      ready: (_, { signal }) => {
        signals.push(signal)
      },
    }),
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

test("the public action returns its typed refusal or its own commit, even if work replies immediately", () => {
  const box = actor(search, {
    onOutput: () => {},
    work: on({ loading: () => ({ _tag: "found", hits: ["Paris"] }) }),
  }).start()
  expectTypeOf(box).toEqualTypeOf<ActorOf<typeof search>>()
  const submit = box.at("idle")!.search
  const refused = submit({ query: " " })
  if (refused._tag !== "refused") throw Error(refused._tag)
  expectTypeOf(refused.reason).toEqualTypeOf<"empty" | "pending">()
  expect(refused.reason).toBe("empty")
  const step = submit({ query: "Paris" })
  if (step._tag !== "accepted") throw Error(step._tag)
  expectTypeOf(step.state._tag).toEqualTypeOf<"loading">()
  expectTypeOf(step.kind).toEqualTypeOf<"enter">()
  expect(step.state.query).toBe("Paris")
  expect(box.get()._tag).toBe("ready")
  expect(box.send("retry")).toEqual({ _tag: "ignored" })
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
  runner.send("start")
  expect(() => runner.send("bad")).toThrow(bug)
  expect(runner.get()._tag).toBe("busy")
  runner.send("finish")
  const responses: string[] = []
  runner.subscribe((s) => {
    if (s._tag === "busy") {
      responses.push(runner.at("busy")!.bad()._tag)
      responses.push(runner.send("finish")._tag)
    }
  })
  expect(runner.send("start")).toMatchObject({ _tag: "accepted", state: { _tag: "busy" } })
  expect(responses).toEqual(["queued", "queued"])
  expect(runner.get()._tag).toBe("idle")
  expect(errors).toEqual([bug])
  runner.stop()
})

test("an update replaces only the keyed subscription and drops messages from its old source", () => {
  const rooms = machine<{
    state: Cases<{ online: { room: string; message: string } }>
    event: Cases<{ switch: { room: string }; receive: { message: string } }>
  }>()({
    initial: { _tag: "online", room: "one", message: "" },
    internal: ["receive"],
    states: {
      online: {
        switch: stay((_, { room }) => ({ room, message: "" })),
        receive: stay(({ room }, { message }) => ({ room, message })),
      },
    },
  })
  const sockets: { signal: AbortSignal; receive: (message: string) => void }[] = []
  const sessions: AbortSignal[] = []
  const chat = actor(rooms, {
    watch: across([
      {
        from: ["online"],
        run: (_, { signal }) => {
          sessions.push(signal)
        },
      },
    ]),
    work: on({
      online: {
        key: (s) => s.room,
        run: (_, { signal, send }) => {
          sockets.push({ signal, receive: (message) => send({ _tag: "receive", message }) })
        },
      },
    }),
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
  const app = actor(reader, {
    watch: across([
      {
        from: ["loading"],
        run: () => () => {
          try {
            outcomes.push(read())
          } catch (cause) {
            outcomes.push(cause)
          }
        },
      },
    ]),
    work: on({
      loading: (_, { get }) => {
        read = () => get()._tag
      },
    }),
  }).start()
  app.send("open")
  expect(read()).toBe("loading")
  app.send("close")
  expect(outcomes).toMatchObject([{ name: "AbortError" }])
  app.stop()
})

test("keyed membership validation throws before watches start", () => {
  const started: string[] = []
  const app = actor(reader, {
    watch: across([
      {
        from: ["off"],
        run: () => {
          started.push("watch")
        },
      },
    ]),
    each: keyed({
      keys: () => [NaN],
      run: () => {
        started.push("each")
      },
    }),
  })
  expect(() => app.start()).toThrow(/Work keys/)
  expect(started).toEqual([])
})

test("a throwing custom clock cancellation does not interrupt sibling cleanup, onStep or entry work", async () => {
  const m = machine("a", {
    a: { go: "b", timeout: after(100, "b") },
    b: {},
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
      work: on({
        a: (_, { signal }) => {
          signal.addEventListener("abort", () => events.push("worker-abort"))
        },
        b: () => {
          events.push("b-start")
        },
      }),
      onStep: ({ step }) => {
        if (step._tag === "accepted") events.push(`step:${step.state._tag}`)
      },
    }).start()
    app.send("go")
    expect(events).toEqual(["cancel", "worker-abort", "step:b", "b-start"])
    expect(await reported.promise).toMatchObject({ message: "clock cancel failed" })
    app.stop()
  } finally {
    process.removeListener("uncaughtException", capture)
    for (const listener of previous) process.on("uncaughtException", listener)
  }
})

test("actor lifetime reads an opts.work getter only once", () => {
  const m = machine("a", { a: { go: "b", wait: after(100, "b") }, b: {} })
  let reads = 0
  const setup = on({ a: () => {} })
  const opts = {
    get work() {
      reads++
      return setup
    },
  }
  const app = actor(m, opts).start()
  expect(reads).toBe(1)
  app.stop()
})

test("work scope.after preserves non-negative delay validation for NaN, negative, and undefined", () => {
  vi.useFakeTimers()
  const m = machine("a", { a: { go: "b" }, b: {} })
  const errors: unknown[] = []
  const app = actor(m, {
    onError: (cause) => errors.push(cause),
    work: on({
      a: (_, scope) => {
        expect(() => scope.after(-1, "go")).toThrow(RangeError)
        expect(() => scope.after(Number.NaN, "go")).toThrow(RangeError)
        scope.after(undefined as unknown as number, "go")
      },
    }),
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
  const app = actor(search, {
    onError() {
      throw failure
    },
    onOutput: (item) => seen.push(item.query),
    work: on({ loading: () => ({ _tag: "found", hits: ["river"] }) }),
  })
  app.subscribe((state) => {
    if (state._tag === "loading") throw Error("observer")
  })
  app.subscribe((state) => seen.push(state._tag))
  app.send(query("water"))
  expect(seen).toEqual(["loading", "ready", "water"])
  expect(() => vi.runAllTicks()).toThrow(failure)
  app.stop()
})
