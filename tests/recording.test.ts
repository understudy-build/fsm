import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"

import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest"

import { batch, watch } from "../src/activities.js"
import { child, group } from "../src/compose.js"
import * as f from "../src/index.js"
import { record } from "../src/inspect.js"
import { reproduce, virtualClock } from "../src/verify.js"
import { emit } from "../src/workflow.js"

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

const opening = f.machine("idle", {
  idle: { nudge: f.to("idle"), late: f.after(1000, "expired"), go: "busy" },
  busy: {},
  expired: { go: "busy" },
})
/** What a report that went through JSON gives on the same machine. */
const rerun = (model: object, app: object) => {
  const { sim, ...rest } = reproduce(
    model as typeof opening,
    JSON.parse(JSON.stringify(record(app))),
  )
  return { ...rest, state: sim.get().state }
}

test("a recording runs its timers from the first subscriber on", () => {
  const clock = virtualClock()
  const app = f.actor(opening, { run: "observed", clock })
  clock.advance(5000)
  onTestFinished(app.subscribe(() => {}))
  clock.advance(500)
  app.attempt("go")
  expect(rerun(opening, app)).toEqual({ status: "same", state: "busy" })
})

test("a recording of an actor without subscribers runs no work", () => {
  const clock = virtualClock()
  const app = f.actor(opening, { run: "observed", clock })
  app.attempt("nudge")
  clock.advance(5000)
  app.attempt("go")
  expect(rerun(opening, app)).toEqual({ status: "same", state: "busy" })
})

test("a mapper that threw on the result of a child throws again without a difference", async () => {
  const upload = f.machine("sending", {
    sending: { send: f.task(f.data<{ url: string }>, { done: "sent", fail: "failed" }) },
    sent: f.data<{ url: string }>,
    failed: {},
  })
  const page = (read: (file: { url: string }) => string) =>
    f.machine("open", {
      open: {
        look: f.stay(),
        file: child(upload, {
          done: { sent: f.to("done", (_, file) => read(file)), failed: "open" },
        }),
      },
      done: f.data<string>,
    })
  const broken = page(({ url }) => url.trim())
  const app = f.actor(broken, {
    onError() {},
    children: { file: { tasks: { send: async () => ({}) as { url: string } } } },
  })
  onTestFinished(() => app.stop())
  await vi.advanceTimersByTimeAsync(0)
  app.attempt("look")
  expect(rerun(broken, app)).toEqual({ status: "same", state: "open" })
  expect(
    rerun(
      page(({ url }) => url ?? "none"),
      app,
    ),
  ).toMatchObject({ status: "different", step: 2 })
})

const seeded = f.machine("open", { open: { finish: "done" }, done: {} })

test("reproduce does not take the throw of one event for that of another", () => {
  const before = f.machine("a", {
    a: { go: "b" },
    b: {
      bad: f.to("c", () => {
        throw new Error("bad data")
      }),
    },
    c: {},
  })
  const app = f.actor(before)
  onTestFinished(() => app.stop())
  app.attempt("go")
  expect(() => app.attempt("bad")).toThrow("bad data")
  expect(rerun(before, app)).toEqual({ status: "same", state: "b" })

  const after = f.machine("a", {
    a: { go: "b" },
    b: {
      kid: child(f.machine("done", { done: {} }), {
        done: {
          done: f.to("c", () => {
            throw new Error("bad child")
          }),
        },
      }),
      bad: "c",
    },
    c: {},
  })
  expect(rerun(after, app)).toEqual({
    status: "different",
    step: 1,
    why: '"bad" came next then, and "kid.done.done" comes next now',
    state: "b",
  })
  const mended = f.machine("a", { a: { go: "b" }, b: { bad: "c" }, c: {} })
  expect(rerun(mended, app)).toMatchObject({
    step: 1,
    why: '"bad" threw Error: bad data then, and does not throw now',
  })
})

test("a mapper that threw when the first subscriber came throws again without a difference", () => {
  const model = f.machine("idle", {
    idle: {
      touch: f.stay(),
      kid: child(f.machine("done", { done: {} }), {
        done: {
          done: f.to("end", () => {
            throw new Error("bad child")
          }),
        },
      }),
      go: "end",
    },
    end: {},
  })
  const app = f.actor(model, { run: "observed", onError() {} })
  app.attempt("touch")
  onTestFinished(app.subscribe(() => {}))
  app.attempt("go")
  expect(rerun(model, app)).toEqual({ status: "same", state: "end" })
})

test("a child that fails to start is a difference only when it did not fail then", () => {
  const page = (kid: object) =>
    f.machine("shut", {
      shut: { open: "page" },
      page: { rows: child(seeded).each(() => kid as string[]), shut: "shut" },
    })
  const [good, bad] = [page(["a"]), page([{}])]
  const app = f.actor(good)
  onTestFinished(() => app.stop())
  app.attempt("open")
  app.attempt("shut")
  expect(rerun(good, app)).toEqual({ status: "same", state: "shut" })
  expect(rerun(bad, app)).toMatchObject({ status: "different", step: 0 })
})

test.each([
  { subscribed: ["true"] },
  { actors: [{ begun: "yes" }] },
  { actors: [{ in: "row", begun: true }] },
  { steps: [{ at: 0, status: "paused", in: ["row"] }] },
])("reproduce refuses a recording with %o", (fields) => {
  const recording = { version: 1, start: { state: "idle" }, steps: [], dropped: 0, ...fields }
  expect(() => reproduce(opening, recording as never)).toThrow("Expected a recording")
})

test("a recording of version 0.1.2 gives a child that starts again its own data", () => {
  const row = f.machine(
    { state: "on", data: 0 },
    { on: f.on(f.data<number>, { inc: f.stay((n) => n + 1) }) },
  )
  const model = f.machine("list", {
    list: { row: child(row), leave: "away" },
    away: { back: "list" },
  })
  const [at, status, place] = [0, "accepted", [["row"]]] as const
  const saved = JSON.stringify({
    version: 1,
    start: { state: "list", children: { row: { state: "on", data: 7, children: {} } } },
    steps: [
      { at, status, event: { type: "leave" }, state: "away" },
      { at, status, event: { type: "back" }, state: "list" },
      { at, in: place, status: "started", state: "on", data: 99 },
      { at, in: place, status, event: { type: "inc" }, state: "on", data: 100 },
    ],
    dropped: 0,
  })
  const { sim, ...rest } = reproduce(model, JSON.parse(saved))
  expect(rest).toEqual({ status: "same" })
  expect(sim.children.row!.get().data).toBe(100)
})

const lamp = f.machine("off", {
  off: { nudge: f.stay(), press: "on", late: f.after(1000, "off") },
  on: { tick: f.after(5, "off") },
})
/** A recording that a production build made, run again in this one. */
async function shipped(model: typeof lamp, play: () => Promise<object>) {
  vi.stubEnv("NODE_ENV", "production")
  const tape = JSON.parse(JSON.stringify(await play()))
  vi.stubEnv("NODE_ENV", "test")
  const { sim, ...rest } = reproduce(model, tape)
  return { ...rest, state: sim.get().state }
}

test("a production recording hears that its actor resumed", async () => {
  const same = await shipped(lamp, async () => {
    const app = f.actor(lamp, { run: "observed" })
    const pause = app.subscribe(() => {})
    const tape = record(app)
    pause()
    await vi.advanceTimersByTimeAsync(5000)
    app.subscribe(() => {})
    app.attempt("press")
    await vi.advanceTimersByTimeAsync(5)
    return tape
  })
  expect(same).toEqual({ status: "same", state: "off" })
})

test("a production recording that rolls over after a pause runs again", async () => {
  const same = await shipped(lamp, async () => {
    const app = f.actor(lamp, { run: "observed" })
    const pause = app.subscribe(() => {})
    const tape = record(app, { limit: 1 })
    pause()
    await vi.advanceTimersByTimeAsync(0)
    app.subscribe(() => {})
    for (let i = 0; i < 4; i++) app.attempt("nudge")
    await vi.advanceTimersByTimeAsync(0)
    app.attempt("press")
    await vi.advanceTimersByTimeAsync(5)
    return tape
  })
  expect(same).toEqual({ status: "same", state: "off" })
})

test("a production recording of an actor without subscribers runs no work", async () => {
  const same = await shipped(lamp, async () => {
    const app = f.actor(lamp, { run: "observed" })
    const tape = record(app)
    await vi.advanceTimersByTimeAsync(200)
    app.attempt("nudge")
    await vi.advanceTimersByTimeAsync(5000)
    app.attempt("press")
    return tape
  })
  expect(same).toEqual({ status: "same", state: "on" })
})

/** The same machine, whose mapper, guard or timer throws the given value. */
const thrower = (cause: unknown) => {
  const fail = (): never => {
    throw cause
  }
  return f.machine("on", {
    on: {
      go: f.to("off", fail),
      nudge: f.stay(),
      open: "guarded",
      tick: f.after(5, f.to("off", fail)),
      job: f.task({ done: f.to("off", fail), fail: "off" }),
    },
    guarded: { nudge: f.stay(), wait: f.after(100, { when: fail, next: "off" }) },
    off: {},
  })
}
const builds = ["development", "production"] as const
/** What reproduce makes of a recording from either build, after a trip through JSON. */
function rebuilt(build: (typeof builds)[number], model: object, tell: () => object) {
  vi.stubEnv("NODE_ENV", build)
  const tape = JSON.parse(JSON.stringify(tell()))
  vi.stubEnv("NODE_ENV", "test")
  const { sim, ...rest } = reproduce(model as typeof lamp, tape)
  return { ...rest, state: sim.get().state }
}

test("the simulation that reproduce returns throws what its machine throws", () => {
  const model = thrower(new Error("bad mapper"))
  const app = f.actor(model, {
    tasks: { job: async () => {} },
    clock: virtualClock(),
    onError() {},
  })
  onTestFinished(() => app.stop())
  expect(() => app.attempt("go")).toThrow("bad mapper")
  const next = () => reproduce(model, JSON.parse(JSON.stringify(record(app)))).sim
  expect(() => next().advance(5)).toThrow("bad mapper")
  expect(() => next().job("job").resolve(undefined)).toThrow("bad mapper")
  expect(() => next().send({ type: "go" } as never)).toThrow("bad mapper")
  const other = f.machine("on", {
    on: {
      go: "off",
      nudge: f.stay(),
      open: "off",
      tick: f.after(
        5,
        f.to("off", (): never => {
          throw new Error("other mapper")
        }),
      ),
      job: f.task({ done: "off", fail: "off" }),
    },
    off: {},
  })
  const { sim, status } = reproduce(other as never as typeof lamp, record(app))
  expect(status).toBe("different")
  expect(sim.get().state).toBe("off")
})

for (const build of builds) {
  test.each([NaN, undefined, new Error("bad mapper")])(
    `an event that threw %s throws again without a difference, in ${build}`,
    (cause) => {
      const model = thrower(cause)
      const app = f.actor(model, { tasks: { job: async () => {} }, onError() {} })
      onTestFinished(() => app.stop())
      const tell = () => {
        const tape = record(app)
        try {
          app.attempt("go")
        } catch {
          // The recording holds the throw.
        }
        vi.advanceTimersByTime(5)
        return tape
      }
      expect(rebuilt(build, model, tell)).toEqual({ status: "same", state: "on" })
    },
  )

  test(`an event that threw is a difference for a machine that takes it, in ${build}`, () => {
    const tell = () => {
      const app = f.actor(thrower(new Error("bad")), {
        tasks: { job: async () => {} },
        onError() {},
      })
      onTestFinished(() => app.stop())
      const tape = record(app)
      expect(() => app.attempt("go")).toThrow("bad")
      return tape
    }
    const mended = f.machine("on", { on: { go: "off" }, off: {} })
    expect(rebuilt(build, mended, tell)).toEqual({
      status: "different",
      step: 0,
      why: '"go" threw Error: bad then, and does not throw now',
      state: "off",
    })
  })

  test(`a guard that threw when a subscriber came throws again without a difference, in ${build}`, () => {
    const model = f.machine("on", {
      on: {
        wait: f.after(100, {
          when: () => {
            throw new Error("bad guard")
          },
          next: "off",
        }),
      },
      off: { nudge: f.stay() },
    })
    const first = () => {
      const app = f.actor(model, { run: "observed" })
      const tape = record(app)
      expect(() => app.subscribe(() => {})).toThrow("bad guard")
      app.attempt("nudge")
      return tape
    }
    const later = () => {
      const app = f.actor(model, { run: "observed" })
      const tape = record(app)
      app.attempt("nudge")
      expect(() => app.subscribe(() => {})).toThrow("bad guard")
      app.attempt("nudge")
      return tape
    }
    expect(rebuilt(build, model, first)).toEqual({ status: "same", state: "on" })
    expect(rebuilt(build, model, later)).toEqual({ status: "same", state: "on" })
    const fixed = f.machine("on", {
      on: { wait: f.after(100, "off") },
      off: { nudge: f.stay() },
    })
    const late = () => {
      const app = f.actor(fixed, { run: "observed" })
      const tape = record(app)
      app.attempt("nudge")
      onTestFinished(app.subscribe(() => {}))
      return tape
    }
    expect(rebuilt(build, model, late)).toMatchObject({
      status: "different",
      why: "Error: bad guard followed",
    })
  })

  test(`two guards that throw the same error are two throws, in ${build}`, () => {
    const shared = new Error("bad guard")
    const when = (): never => {
      throw shared
    }
    const kid = f.machine("on", { on: { tick: f.after(5, { when, next: "off" }) }, off: {} })
    const model = f.machine("on", {
      on: { left: child(kid), right: child(kid) },
    })
    const tell = () => {
      const app = f.actor(model, { run: "observed", onError() {} })
      const tape = record(app)
      app.subscribe(() => {})
      expect(tape.steps.filter(({ status }) => status === "failed")).toHaveLength(2)
      return tape
    }
    expect(rebuilt(build, model, tell)).toEqual({ status: "same", state: "on" })
  })

  test.each(["timer", "child", "listener"])(
    `a throw in a %s is one throw, in ${build}`,
    (source) => {
      vi.stubEnv("NODE_ENV", build)
      const fail = (): never => {
        throw new Error("bad mapper")
      }
      const door = f.machine("shut", { shut: { open: "open" }, open: {} })
      const model = f.machine("on", {
        on: {
          nudge: f.stay(),
          go: f.to("off", fail),
          tick: f.after(5, f.to("off", fail)),
          door: child(door, { done: { open: f.to("off", fail) } }),
        },
        off: {},
      })
      const app = f.actor(model, { onError() {} })
      onTestFinished(() => app.stop())
      const tape = record(app)
      if (source === "timer") vi.advanceTimersByTime(5)
      if (source === "child") app.children.door!.attempt("open")
      if (source === "listener") {
        onTestFinished(app.subscribe(() => void app.attempt("go")))
        app.attempt("nudge")
      }
      expect(tape.steps.flatMap(({ error, status }) => (error ? [status] : []))).toEqual([
        "cancelled",
      ])
    },
  )

  test(`a step limit that is thrown again later is another throw, in ${build}`, () => {
    vi.stubEnv("NODE_ENV", build)
    const model = f.machine("on", { on: { nudge: f.stay() } })
    const app = f.actor(model, { maxSteps: 1, onError() {} })
    onTestFinished(() => app.stop())
    const tape = record(app)
    let limit: unknown
    app.subscribe(() => {
      if (limit) throw limit
      app.attempt("nudge")
    })
    try {
      app.attempt("nudge")
    } catch (cause) {
      limit = cause
    }
    app.attempt("nudge")
    expect(tape.steps.map(({ status }) => status)).toEqual([
      "accepted",
      "failed",
      "cancelled",
      "accepted",
      "failed",
    ])
  })

  test(`a paused actor records its step limit, in ${build}`, () => {
    vi.stubEnv("NODE_ENV", build)
    const model = f.machine("on", { on: { ping: f.stay(() => emit(undefined, "again")) } })
    const app: f.ActorOf<typeof model> = f.actor(model, {
      run: "observed",
      maxSteps: 2,
      onOutput: () => void app.attempt("ping"),
    })
    app.subscribe(() => {})()
    const tape = record(app)
    expect(() => app.attempt("ping")).toThrow(f.FeedbackLoop)
    app.subscribe(() => {})
    const seen = tape.steps.map(({ status }) => status)
    expect(seen.slice(seen.indexOf("accepted"))).toEqual([
      "accepted",
      "accepted",
      "failed",
      "cancelled",
      "resumed",
    ])
  })

  test(`a recording can begin in a listener, in ${build}`, () => {
    const done = f.machine("done", { done: {} })
    const model = f.machine("off", {
      off: { go: "on" },
      on: { first: child(done, { done: { done: "end" } }) },
      end: {},
    })
    const tell = () => {
      const app = f.actor(model)
      onTestFinished(() => app.stop())
      let tape: ReturnType<typeof record>
      app.subscribe(() => (tape ??= record(app)))
      app.attempt("go")
      return tape!
    }
    expect(rebuilt(build, model, tell)).toEqual({ status: "same", state: "end" })
  })

  test(`a state that was entered in a pause has no work yet, in ${build}`, () => {
    vi.stubEnv("NODE_ENV", build)
    const load = f.task({ done: "done", fail: "done", onUnsubscribe: "finish" })
    const door = f.machine("off", { off: { go: "busy" }, busy: { load }, done: {} })
    const model = f.machine("one", {
      open: group({ one: { go: "two" }, two: { load } }, { door: child(door), leave: "done" }),
      done: {},
    })
    const tasks = { load: () => new Promise<never>(() => {}) }
    const app = f.actor(model, { run: "observed", tasks, children: { door: { tasks } } })
    app.subscribe(() => {})()
    app.attempt("go")
    app.children.door!.attempt("go")
    const tape = record(app)
    const { sim, status } = reproduce(model, tape)
    const pending = () => [sim.pending.length, sim.children.door!.pending.length]
    expect([status, ...pending()]).toEqual(["same", 0, 0])
    sim.resume()
    expect(pending()).toEqual([1, 1])
  })

  test(`a direct send that throws starts no work again, in ${build}`, () => {
    const fail = (): never => {
      throw new Error("bad mapper")
    }
    const kid = f.machine("on", {
      on: { tick: f.after(5, { when: fail, next: "off" }) },
      off: {},
    })
    const model = f.machine("on", { on: { go: f.to("off", fail), kid: child(kid) }, off: {} })
    const tell = () => {
      const app = f.actor(model, { onError() {} })
      onTestFinished(() => app.stop())
      const tape = record(app)
      expect(() => app.attempt("go")).toThrow("bad mapper")
      return tape
    }
    expect(rebuilt(build, model, tell)).toEqual({ status: "same", state: "on" })
  })

  test(`a step limit that a subscriber hits is recorded once, in ${build}`, () => {
    vi.stubEnv("NODE_ENV", build)
    const done = f.machine("done", { done: {} })
    const model = f.machine("on", { on: { kid: child(done, { done: { done: f.to("on") } }) } })
    const app = f.actor(model, { run: "observed" })
    const tape = record(app)
    expect(() => app.subscribe(() => {})).toThrow(f.FeedbackLoop)
    expect(tape.steps.filter(({ status }) => status === "failed")).toHaveLength(1)
  })

  test(`an actor that was restored and never ran has no children or work, in ${build}`, () => {
    const model = f.machine("here", {
      here: {
        nudge: f.stay(),
        door: child(lamp),
        load: f.task({ done: "gone", fail: "gone", onUnsubscribe: "finish" }),
      },
      gone: {},
    })
    const restore = { state: "here", children: { door: { state: "on", children: {} } } }
    vi.stubEnv("NODE_ENV", build)
    const app = f.actor(model, {
      run: "observed",
      restore: restore as never,
      tasks: { load: () => new Promise<never>(() => {}) },
    })
    const tape = record(app)
    app.attempt("nudge")
    expect([tape.subscribed, tape.actors]).toEqual([false, [{ begun: false }]])
    const { status, sim } = reproduce(model, tape)
    expect([status, sim.children.door, sim.pending]).toEqual(["same", undefined, []])
    onTestFinished(app.subscribe(() => {}))
    vi.advanceTimersByTime(5)
    const later = reproduce(model, tape)
    expect([later.status, later.sim.children.door!.get().state]).toEqual(["same", "off"])
  })

  test(`work of a state that a paused actor entered waits for a subscriber, in ${build}`, () => {
    const model = f.machine("off", {
      off: { go: "calls" },
      calls: {
        nudge: f.stay(),
        all: batch<number>()(() => [] as string[], { done: "done", fail: "off" }),
      },
      done: {},
    })
    const tell = () => {
      const app = f.actor(model, { run: "observed", tasks: { all: async () => 1 } })
      app.subscribe(() => {})()
      app.attempt("go")
      const tape = record(app, { limit: 1 })
      app.attempt("nudge")
      return tape
    }
    expect(rebuilt(build, model, tell).status).toBe("same")
  })

  test(`a recording that starts in a pause still has the children, in ${build}`, () => {
    const door = f.machine("shut", {
      shut: { open: "open" },
      open: { close: "shut", swing: f.after(5, "shut") },
    })
    const model = f.machine("here", {
      here: {
        door: child(door),
        rows: child(door).each(() => [1, "1"]),
        load: f.task({ done: "gone", fail: "gone" }),
      },
      gone: {},
    })
    const tell = () => {
      const app = f.actor(model, {
        run: "observed",
        tasks: { load: async () => {} },
      })
      const leave = app.subscribe(() => {})
      app.children.door!.attempt("open")
      leave()
      const tape = record(app, { limit: 1 })
      app.children.door!.attempt("close")
      app.children.rows!.get("1")!.attempt("open")
      app.children.door!.attempt("open")
      onTestFinished(app.subscribe(() => {}))
      vi.advanceTimersByTime(5)
      return tape
    }
    expect(rebuilt(build, model, tell)).toEqual({ status: "same", state: "here" })
  })
}

test("reproduce tells the keys 1, '1' and 1n apart", () => {
  const row = f.machine("on", { on: { tick: f.after(5, "off") }, off: {} })
  const list = (ids: readonly (string | number | bigint)[]) =>
    f.machine("on", { on: { rows: child(row).each(() => ids) } })
  const clock = virtualClock()
  const app = f.actor(list([1, "1"]), { clock })
  onTestFinished(() => app.stop())
  clock.advance(5)
  expect(rerun(list([1, "1"]), app)).toEqual({ status: "same", state: "on" })
  for (const [other, name] of [
    ["1", '"1"'],
    [1n, "1n"],
  ] as const)
    expect(rerun(list([other, 1]), app)).toMatchObject({
      status: "different",
      why: `"tick.after" in rows[1] came next then, and "tick.after" in rows[${name}] comes next now`,
    })
})

test("recorders of a production actor come and go without a trace in each other", () => {
  vi.stubEnv("NODE_ENV", "production")
  const door = f.machine("shut", { shut: { open: "open" }, open: { close: "shut" } })
  const model = f.machine("on", { on: { nudge: f.stay(), door: child(door) } })
  const app = f.actor(model, { run: "observed" })
  const leave = app.subscribe(() => {})
  const seen = ({ steps }: ReturnType<typeof record>) =>
    steps.map(({ status, event }) => event?.type ?? status)
  const old = record(app)
  old.stop()
  const kid = record(app.children.door!)
  const [all, twin] = [record(app), record(app)]
  app.children.door!.attempt("open")
  old.stop()
  kid.stop()
  twin.stop()
  app.children.door!.attempt("close")
  leave()
  app.subscribe(() => {})
  app.attempt("nudge")
  expect(seen(old)).toEqual([])
  expect(seen(kid)).toEqual(["open"])
  expect(seen(twin)).toEqual(["open"])
  expect(seen(all)).toEqual(["open", "close", "paused", "paused", "resumed", "resumed", "nudge"])
  app.stop()
})

test("the recorder of a child does not hide its last error from that of the parent", () => {
  vi.stubEnv("NODE_ENV", "production")
  const kid = f.machine("on", { on: { feed: watch({ each: f.stay() }) } })
  const model = f.machine("on", { on: { kid: child(kid), leave: "off" }, off: {} })
  const feed = () => () => {
    throw new Error("bad cleanup")
  }
  const app = f.actor(model, { onError() {}, children: { kid: { watch: { feed } } } })
  const tapes = [record(app.children.kid!), record(app)]
  app.attempt("leave")
  for (const { steps } of tapes)
    expect(steps.filter(({ error }) => error)).toMatchObject([{ status: "failed" }])
})

test("a child starts where it did then, also after one of the same name was restored", () => {
  const row = f.machine({ state: "on", data: 0 }, { on: f.data<number> })
  const model = f.machine("list", {
    list: { row: child(row), leave: "away" },
    away: { back: "list" },
  })
  const restore = {
    state: "list",
    children: { row: { state: "on", data: 7, children: {} } },
  }
  const app = f.actor(model, { restore: restore as never })
  onTestFinished(() => app.stop())
  app.attempt("leave")
  app.attempt("back")
  const { sim } = reproduce(model, record(app))
  expect(app.children.row!.get().data).toBe(0)
  expect(sim.children.row!.get().data).toBe(0)
})

test("a stopped production recording leaves nothing in the actor", async () => {
  setFlagsFromString("--expose-gc")
  const collect = runInNewContext("gc") as () => void
  vi.stubEnv("NODE_ENV", "production")
  const note = f.machine("on", { on: { write: f.stay((_data, _note: { text: string }) => {}) } })
  const model = f.machine("on", {
    on: { ping: f.stay((_data, _ping: { n: number }) => {}), note: child(note) },
  })
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  const refs = (() => {
    const tape = record(app)
    const [ping, write] = [{ n: 1 }, { text: "a" }]
    app.attempt("ping", ping)
    app.children.note!.attempt("write", write)
    tape.stop()
    return [new WeakRef(ping), new WeakRef(write)]
  })()
  // The next turn of the event loop lets go of weak references that were just read.
  vi.useRealTimers()
  await new Promise((done) => setTimeout(done))
  collect()
  expect(refs.map((ref) => ref.deref())).toEqual([undefined, undefined])
  expect(app.children.note!.get()).toEqual({ state: "on" })
})

test("a closed child does not keep a stopped production recording, nor show it", async () => {
  setFlagsFromString("--expose-gc")
  const collect = runInNewContext("gc") as () => void
  vi.stubEnv("NODE_ENV", "production")
  const model = f.machine("on", {
    on: { ping: f.stay((_data, _ping: { n: number }) => {}), lamp: child(lamp), leave: "off" },
    off: {},
  })
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  const closed = app.children.lamp!
  const ref = (() => {
    const tape = record(app)
    const ping = { n: 1 }
    app.attempt("ping", ping)
    app.attempt("leave")
    tape.stop()
    return new WeakRef(ping)
  })()
  expect(record(closed).steps).toEqual([])
  vi.useRealTimers()
  await new Promise((done) => setTimeout(done))
  collect()
  expect(ref.deref()).toBeUndefined()
})
