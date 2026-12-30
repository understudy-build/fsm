import { expect, test, vi } from "vitest"
import * as z from "zod"

import { batch, deadline, debounce, resource, watch } from "../src/activities.js"
import { child, group, parallel, position } from "../src/compose.js"
import * as f from "../src/index.js"
import { explain, record } from "../src/inspect.js"
import * as persist from "../src/persist.js"
import { reproduce } from "../src/reproduce.js"
import { virtualClock } from "../src/verify.js"
import { when } from "../src/workflow.js"

/** A clock that starts where another process stopped, plus the time that nobody ran. */
function clockAt(ms: number) {
  const clock = virtualClock()
  clock.advance(ms)
  return clock
}
function ok<A>(result: { readonly status: string; readonly value?: A }): A {
  if (result.status !== "ok") throw new Error(JSON.stringify(result))
  return result.value as A
}
const never = () => new Promise<never>(() => {})
const file = (value: unknown) => JSON.stringify({ version: 1, value })

/** A task that records its calls and never answers by itself. */
function service<V>() {
  const calls: { input: unknown; runId: string; resolve: (value: V) => void }[] = []
  function run(input: unknown, { runId }: { runId: string }) {
    return new Promise<V>((resolve) => calls.push({ input, runId, resolve }))
  }
  return { calls, run }
}

/** A key-value store in memory, and the work that it holds for the actor. */
function shelf() {
  const entries = new Map<string, string>()
  const storage: persist.SyncStorage = {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, value),
  }
  const node = () => JSON.parse(entries.get("k")!).value
  return { entries, storage, node, saved: () => node().work }
}

const session = f.machine("active", {
  active: { touch: f.stay(), leave: "away", expiry: f.after(100, "expired") },
  away: { back: "active" },
  expired: {},
})

test("a timer counts the time while nothing ran, on another actor", () => {
  const codec = persist.tree(session)
  const app = f.actor(session, { clock: clockAt(1_000) })
  const text = ok(codec.save(app))
  app.stop()
  const clock = clockAt(1_060)
  const next = f.actor(session, { clock, restore: ok(codec.restore(text)) })
  next.view.send.touch!()
  clock.advance(39)
  expect(next.get().state).toBe("active")
  clock.advance(1)
  expect(next.get().state).toBe("expired")
  next.stop()

  const late = clockAt(9_000)
  const overdue = f.actor(session, { clock: late, restore: ok(codec.restore(text)) })
  expect(overdue.get().state).toBe("active")
  late.advance(0)
  expect(overdue.get().state).toBe("expired")
  overdue.stop()
})

test("a restored timer belongs to its visit, and the next visit gets a full delay", () => {
  const codec = persist.tree(session)
  const app = f.actor(session, { clock: clockAt(0) })
  const restore = ok(codec.restore(ok(codec.save(app))))
  app.stop()
  const clock = clockAt(90)
  const next = f.actor(session, { clock, restore })
  next.attempt("leave")
  next.attempt("back")
  clock.advance(99)
  expect(next.get().state).toBe("active")
  clock.advance(1)
  expect(next.get().state).toBe("expired")
  next.stop()
})

test("the timer that was due first fires first after a long absence", () => {
  const model = f.machine("open", {
    open: { hard: f.after(60, "closed"), idle: f.after(10, "warned") },
    warned: {},
    closed: {},
  })
  const codec = persist.tree(model)
  const app = f.actor(model, { clock: clockAt(0) })
  const restore = ok(codec.restore(ok(codec.save(app))))
  app.stop()
  const clock = clockAt(500)
  const next = f.actor(model, { clock, restore })
  clock.advance(0)
  expect(next.get().state).toBe("warned")
  next.stop()
})

test("an overdue deadline takes its turn among the overdue timers", () => {
  const model = f.machine(
    { state: "open", data: { closesAt: 10 } },
    {
      open: f.on(f.schema(z.strictObject({ closesAt: z.number() })), {
        idle: f.after(60, "warned"),
        closing: deadline(({ closesAt }) => closesAt, "closed"),
      }),
      warned: {},
      closed: {},
    },
  )
  const codec = persist.tree(model)
  const app = f.actor(model, { clock: clockAt(0) })
  const restore = ok(codec.restore(ok(codec.save(app))))
  app.stop()
  const clock = clockAt(500)
  const next = f.actor(model, { clock, restore })
  clock.advance(0)
  expect(next.get().state).toBe("closed")
  next.stop()
})

test("a clock that moved backwards never lengthens a delay", () => {
  const codec = persist.tree(session)
  const app = f.actor(session, { clock: clockAt(5_000) })
  const restore = ok(codec.restore(ok(codec.save(app))))
  app.stop()
  const clock = clockAt(0)
  const next = f.actor(session, { clock, restore })
  clock.advance(100)
  expect(next.get().state).toBe("expired")
  next.stop()
})

const amount = z.strictObject({ cents: z.number() })
const checkout = f.machine("cart", {
  cart: { pay: "paying" },
  paying: f.on(f.schema(amount), {
    note: f.stay(),
    cancel: "cart",
    charge: f.task({ input: "cents", done: "paid", fail: "cart" }),
  }),
  paid: { again: "paying" },
})

test("an unfinished task runs again under the same ID, and a new visit gets another", () => {
  const codec = persist.tree(checkout)
  const first = service<void>()
  const app = f.actor(checkout, { tasks: { charge: first.run } })
  app.attempt("pay", { cents: 5 })
  const text = ok(codec.save(app))
  app.stop()
  const second = service<void>()
  const next = f.actor(checkout, {
    restore: ok(codec.restore(text)),
    tasks: { charge: second.run },
  })
  expect(second.calls).toMatchObject([{ input: 5, runId: first.calls[0]!.runId }])
  // Saving again before the reply still names the same run.
  expect(ok(codec.save(next))).toBe(text)
  next.attempt("cancel")
  next.attempt("pay", { cents: 5 })
  expect(second.calls).toHaveLength(2)
  expect(second.calls[1]!.runId).not.toBe(second.calls[0]!.runId)
  next.stop()
})

test("work that replied stays finished, while a changed key starts a new run", async () => {
  const model = f.machine(
    { state: "editing", data: { id: 1, name: "" } },
    {
      editing: f.on(f.schema(z.strictObject({ id: z.number(), name: z.string() })), {
        open: f.stay((data, id: number) => ({ ...data, id })),
        load: f.task(f.data<string>, {
          input: "id",
          done: f.stay((data, name) => ({ ...data, name })),
          fail: f.stay((data) => data),
        }),
        tip: f.after(
          10,
          f.stay((data) => ({ ...data, name: data.name + "!" })),
        ),
      }),
    },
  )
  const codec = persist.tree(model)
  const clock = clockAt(0)
  const first = service<string>()
  const app = f.actor(model, { clock, tasks: { load: first.run } })
  first.calls[0]!.resolve("Ada")
  await expect.poll(() => app.get().data.name).toBe("Ada")
  clock.advance(10)
  const restore = ok(codec.restore(ok(codec.save(app))))
  app.stop()
  const later = clockAt(50)
  const second = service<string>()
  const next = f.actor(model, { restore, clock: later, tasks: { load: second.run } })
  later.advance(100)
  expect(second.calls).toEqual([])
  expect(next.get().data).toEqual({ id: 1, name: "Ada!" })
  expect(String(explain(next))).toContain("it fired since editing was entered")
  // The save does not hold the result, so a send that joins the finished run cannot report it.
  const joined = next.view.send.open(1)
  await expect(joined.tasks.load).resolves.toEqual({ status: "cancelled" })
  next.view.send.open(2)
  expect(second.calls).toMatchObject([{ input: 2 }])
  next.stop()
})

test("every operation of a batch shares the ID of its run", () => {
  const model = f.machine("sending", {
    sending: { mail: batch<void>()([1, 2], { done: "sent", fail: "sent" }) },
    sent: f.discard,
  })
  const codec = persist.tree(model)
  const first = service<void>()
  const app = f.actor(model, { tasks: { mail: first.run } })
  const restore = ok(codec.restore(ok(codec.save(app))))
  app.stop()
  const second = service<void>()
  f.actor(model, { restore, tasks: { mail: second.run } }).stop()
  const { runId } = first.calls[0]!
  expect(second.calls).toMatchObject([
    { input: 1, runId },
    { input: 2, runId },
  ])
})

test("a resource is acquired again, because its receipt belongs to the old process", () => {
  const model = f.machine("locked", {
    locked: { leave: "free", lock: resource<string>()({ done: f.stay(), fail: "free" }) },
    free: {},
  })
  const codec = persist.tree(model)
  const lock = service<string>()
  const tasks = { lock: lock.run, "lock.release": never }
  const app = f.actor(model, { tasks })
  const text = ok(codec.save(app))
  expect(text).toBe(file({ state: "locked", children: {} }))
  app.stop()
  f.actor(model, { restore: ok(codec.restore(text)), tasks }).stop()
  expect(lock.calls).toHaveLength(2)
})

const upload = f.machine("sending", {
  sending: { save: f.task({ done: "sent", fail: "sent" }), limit: f.after(30, "sent") },
  sent: {},
})

test("a child, a keyed child, a region and a nested region each continue their own work", () => {
  const nested = f.machine("up", { up: parallel({ inner: upload }) })
  const model = f.machine("page", {
    page: parallel({ left: upload, right: nested })({
      one: child(upload),
      many: child(upload).each(() => ["a", 1]),
    }),
  })
  const codec = persist.tree(model)
  type Restore = Extract<ReturnType<typeof codec.restore>, { status: "ok" }>["value"]
  function start(ms: number, restore?: Restore) {
    const clock = clockAt(ms)
    const { calls, run } = service<void>()
    const tasks = { tasks: { save: run } }
    const children = { left: tasks, right: { children: { inner: tasks } }, one: tasks, many: tasks }
    const app = f.actor(model, { clock, children, restore })
    return { app, clock, runs: calls.map(({ runId }) => runId).sort() }
  }
  const first = start(0)
  expect(new Set(first.runs).size).toBe(5)
  const restore = ok(codec.restore(ok(codec.save(first.app))))
  first.app.stop()
  const { app, clock, runs } = start(20, restore)
  expect(runs).toEqual(first.runs)
  const states = () => {
    const { left, right } = app.get().data
    const { one, many } = app.children
    return [left, right.data.inner, one!.get(), ...[...many!.values()].map((item) => item.get())]
  }
  clock.advance(9)
  expect(states().map(({ state }) => state)).toEqual(Array(5).fill("sending"))
  clock.advance(1)
  expect(states().map(({ state }) => state)).toEqual(Array(5).fill("sent"))
  app.stop()
})

test("a group keeps its work through a pure step, and a step that leaves it drops the rest", () => {
  const model = f.machine("editing", {
    form: group(
      { editing: { next: "review", tip: f.after(10, "review") }, review: { edit: "editing" } },
      { expiry: f.after(100, "expired") },
    ),
    expired: {},
  })
  const codec = persist.tree(model)
  const app = f.actor(model, { clock: clockAt(0) })
  const restore = ok(codec.restore(ok(codec.save(app))))
  app.stop()
  expect(restore.work).toEqual([
    { name: "expiry", due: 100 },
    { name: "tip", due: 10 },
  ])
  const moved = position(model, { restore }).next as Record<string, () => unknown>
  const step = moved.next!() as { position: Parameters<typeof codec.save>[0] }
  const stored = ok(codec.restore(ok(codec.save(step.position))))
  expect(stored.state).toBe("review")
  expect(stored.work).toEqual([{ name: "expiry", due: 100 }])
  const clock = clockAt(99)
  const next = f.actor(model, { clock, restore: stored })
  clock.advance(1)
  expect(next.get().state).toBe("expired")
  next.stop()
})

test("a pure update keeps a region that it did not touch, and restarts the one it moved", () => {
  const side = f.machine("on", {
    on: { turn: "off", dim: f.after(50, "off") },
    off: { turn: "on", wake: f.after(70, "on") },
  })
  const other = f.machine("on", { on: { limit: f.after(50, "off") }, off: {} })
  const model = f.machine("both", { both: parallel({ left: side, right: other }) })
  const codec = persist.tree(model)
  const app = f.actor(model, { clock: clockAt(0) })
  const restore = ok(codec.restore(ok(codec.save(app))))
  app.stop()
  const step = position(model, { restore }).next.turn()
  if (step.status !== "accepted") throw new Error(step.status)
  expect(ok(codec.restore(ok(codec.save(step.position)))).regions).toEqual({
    right: { work: [{ name: "limit", due: 50 }] },
  })
})

test("a debounce continues after a restart, and a pure public edit restarts it", () => {
  const model = f.machine("typing", {
    typing: { edit: f.stay(), save: debounce(100, "saved") },
    saved: {},
  })
  const codec = persist.tree(model)
  const app = f.actor(model, { clock: clockAt(0) })
  const restore = ok(codec.restore(ok(codec.save(app))))
  app.stop()
  const placed = position(model, { restore })
  if (!placed.is("typing")) throw new Error(placed.state)
  const step = placed.next.edit()
  if (step.status !== "accepted") throw new Error(step.status)
  expect(ok(codec.save(step.position))).toBe(file({ state: "typing", children: {} }))
  const clock = clockAt(70)
  const next = f.actor(model, { clock, restore })
  clock.advance(20)
  next.view.send.edit!()
  clock.advance(99)
  expect(next.get().state).toBe("typing")
  clock.advance(1)
  expect(next.get().state).toBe("saved")
  next.stop()
})

test("an automatic rule that moves a restored machine leaves its old work behind", () => {
  let ready = false
  const model = f.machine("waiting", {
    waiting: { go: when(() => ready, "running"), patience: f.after(10, "failed") },
    running: { limit: f.after(10, "failed") },
    failed: {},
  })
  const codec = persist.tree(model)
  const app = f.actor(model, { clock: clockAt(0) })
  const restore = ok(codec.restore(ok(codec.save(app))))
  app.stop()
  ready = true
  const clock = clockAt(8)
  const next = f.actor(model, { clock, restore })
  clock.advance(9)
  expect(next.get().state).toBe("running")
  clock.advance(1)
  expect(next.get().state).toBe("failed")
  next.stop()
})

test("an observed actor continues saved work once, then a pause restarts it as usual", () => {
  const codec = persist.tree(session)
  const app = f.actor(session, { clock: clockAt(0) })
  const restore = ok(codec.restore(ok(codec.save(app))))
  app.stop()
  const clock = clockAt(50)
  const next = f.actor(session, { run: "observed", clock, restore })
  // A send before the first subscriber keeps the saved visit.
  next.view.send.touch!()
  const leave = next.subscribe(() => {})
  clock.advance(49)
  expect(next.get().state).toBe("active")
  leave()
  next.subscribe(() => {})
  clock.advance(99)
  expect(next.get().state).toBe("active")
  clock.advance(1)
  expect(next.get().state).toBe("expired")
  next.stop()
})

test("a save without work still loads and starts its work, and malformed work is rejected", () => {
  const codec = persist.tree(session)
  const clock = clockAt(0)
  const restore = ok(codec.restore(file({ state: "active", children: {} })))
  const app = f.actor(session, { clock, restore })
  clock.advance(99)
  expect(app.get().state).toBe("active")
  clock.advance(1)
  expect(app.get().state).toBe("expired")
  app.stop()
  // A release that renames its work must not lose what people saved.
  const renamed = file({ state: "active", work: [{ name: "timeout", due: 1 }], children: {} })
  expect(codec.restore(renamed).status).toBe("ok")
  const name = "a"
  const broken = [null, {}, name, { name }, { name, due: "1" }, { name, id: "" }, { due: 1 }]
  const entries = [...broken, { name, done: false }, { name, due: 1, id: "x" }, { name: 1, due: 1 }]
  for (const work of [null, {}, 1, ...entries.map((entry) => [entry])])
    expect(codec.restore(file({ state: "active", work, children: {} }))).toMatchObject({
      status: "invalid",
      issues: [{ path: ["work"] }],
    })
})

test("an attached store names a run before its service starts, and records a refused reply", async () => {
  const model = f.machine("idle", {
    idle: { go: "sending" },
    sending: {
      send: f.task(f.data<number>, { done: f.stay(() => f.refuse("unusable")), fail: "idle" }),
    },
  })
  const { storage, saved } = shelf()
  const store = persist.persister(storage, persist.tree(model))
  const seen: unknown[] = []
  let answer: (value: number) => void = () => {}
  const app = f.actor(model, {
    tasks: {
      send(_, { runId }) {
        seen.push(saved(), [{ name: "send", id: runId }])
        return new Promise<number>((resolve) => (answer = resolve))
      },
    },
  })
  store.attach(app, "k")
  app.attempt("go")
  expect(seen).toHaveLength(2)
  expect(seen[0]).toEqual(seen[1])
  answer(1)
  await expect.poll(saved).toEqual([{ name: "send", done: true }])
  app.stop()
})

test("an attached store learns of work that starts with the first subscriber", () => {
  const paired = f.machine("both", { both: parallel({ left: upload, right: upload }) })
  const { entries, storage, node, saved } = shelf()
  const clock = clockAt(0)

  const { calls, run: save } = service<void>()
  const children = { left: { tasks: { save } }, right: { tasks: { save } } }
  const both = f.actor(paired, { run: "observed", clock, children })
  persist.persister(storage, persist.tree(paired)).attach(both, "k")
  both.subscribe(() => {})
  expect(node().regions).toMatchObject({
    left: { work: expect.arrayContaining([{ name: "save", id: calls[0]!.runId }]) },
    right: { work: expect.arrayContaining([{ name: "save", id: calls[1]!.runId }]) },
  })
  both.stop()
  entries.clear()

  // The send selects the work, while nothing starts before someone subscribes.
  const app = f.actor(checkout, { run: "observed", tasks: { charge: save } })
  app.attempt("pay", { cents: 5 })
  persist.persister(storage, persist.tree(checkout)).bind("k").attach(app, { moved: false })
  expect(entries.size).toBe(0)
  app.subscribe(() => {})
  expect(saved()).toEqual([{ name: "charge", id: calls[2]!.runId }])
  app.stop()
})

test("an attached store writes once for each commit", () => {
  const { entries, saved } = shelf()
  let writes = 0
  const storage: persist.SyncStorage = {
    getItem: () => null,
    setItem(key, value) {
      writes++
      entries.set(key, value)
    },
  }
  const clock = clockAt(0)
  const app = f.actor(session, { clock })
  persist.persister(storage, persist.tree(session)).attach(app, "k")
  expect(writes).toBe(1)
  app.view.send.touch!()
  expect(writes).toBe(2)
  app.view.send.leave!()
  expect(writes).toBe(3)
  clock.advance(5)
  app.view.send.back!()
  expect(writes).toBe(4)
  expect(saved()).toEqual([{ name: "expiry", due: 105 }])
  app.stop()
})

test("a recording that starts beside a running timer reproduces it", () => {
  const model = f.machine("on", {
    on: { ping: f.stay(), limit: f.after(100, "off") },
    off: {},
  })
  const clock = clockAt(1_000)
  const app = f.actor(model, { clock })
  clock.advance(40)
  const tape = record(app)
  for (let i = 0; i < 5; i++) app.attempt("ping")
  clock.advance(60)
  const recording = tape.toJSON()
  tape.stop()
  app.stop()
  expect(recording.steps.at(-1)).toMatchObject({ state: "off" })
  expect(reproduce(model, recording).status).toBe("same")
})

test("an attached store records a refused reply of a child and of its own child", () => {
  const leaf = f.machine("on", {
    on: {
      tip: f.after(
        5,
        f.stay(() => f.refuse("no")),
      ),
      ping: f.stay(),
    },
  })
  const branch = f.machine("up", {
    up: {
      leaf: child(leaf),
      hint: f.after(
        7,
        f.stay(() => f.refuse("no")),
      ),
    },
  })
  const root = f.machine("page", { page: { branch: child(branch) } })
  const clock = clockAt(0)
  const app = f.actor(root, { clock })
  const codec = persist.tree(root)
  const { entries, storage } = shelf()
  const detach = persist.persister(storage, codec).attach(app, "k")
  clock.advance(5)
  expect(entries.get("k")).toBe(ok(codec.save(app)))
  expect(entries.get("k")).toContain('{"name":"tip","done":true}')
  clock.advance(2)
  expect(entries.get("k")).toBe(ok(codec.save(app)))
  expect(entries.get("k")).toContain('{"name":"hint","done":true}')
  detach()
  const last = entries.get("k")
  app.children.branch!.children.leaf!.attempt("ping")
  expect(entries.get("k")).toBe(last)
  app.stop()
})

test("a save leaves an actor that nobody observes as it was", () => {
  const codec = persist.tree(session)
  const clock = clockAt(0)
  const app = f.actor(session, { run: "observed", clock })
  app.attempt("touch")
  expect(ok(codec.save(app))).toBe(file({ state: "active", children: {} }))
  clock.advance(100)
  app.subscribe(() => {})
  clock.advance(99)
  expect(app.get().state).toBe("active")
  clock.advance(1)
  expect(app.get().state).toBe("expired")
  app.stop()
})

test("timers that are due together fire in the order in which they started", () => {
  const model = f.machine(
    { state: "open", data: { n: 0 } },
    {
      open: f.on(f.schema(z.strictObject({ n: z.number() })), {
        bump: f.stay(({ n }) => ({ n: n + 1 })),
        ping: f.stay((data) => data),
        first: f.after(10, { key: ({ n }) => n, next: "one" }),
        second: f.after(10, "two"),
      }),
      one: f.discard,
      two: f.discard,
    },
  )
  const codec = persist.tree(model)
  const clock = clockAt(0)
  const app = f.actor(model, { clock })
  app.attempt("bump")
  const text = ok(codec.save(app))
  clock.advance(10)
  expect(app.get().state).toBe("two")
  app.stop()
  const placed = position(model, { restore: ok(codec.restore(text)) })
  if (!placed.is("open")) throw new Error(placed.state)
  const step = placed.next.ping()
  if (step.status !== "accepted") throw new Error(step.status)
  const stepped = ok(codec.save(step.position))
  for (const [ms, left, saved] of [
    [4, 6, text],
    [500, 0, text],
    [4, 6, stepped],
  ] as const) {
    const later = clockAt(ms)
    const restore = ok(codec.restore(saved))
    const next = f.actor(model, { run: "observed", clock: later, restore })
    // A step before the first subscriber keeps the saved order.
    next.attempt("ping")
    next.subscribe(() => {})
    later.advance(left)
    expect(next.get().state).toBe("two")
    next.stop()
  }
})

test("a restored timer starts before a task, which can already see when it fires", () => {
  const model = f.machine("busy", {
    busy: { work: f.task({ done: "over", fail: "over" }), limit: f.after(60, "over") },
    over: {},
  })
  const codec = persist.tree(model)
  const seen: unknown[] = []
  function open(ms: number, text?: string) {
    const clock = clockAt(ms)
    const restore = text === undefined ? undefined : ok(codec.restore(text))
    const work = () => (seen.push(clock.next), never())
    return f.actor(model, { clock, restore, tasks: { work } })
  }
  const app = open(0)
  const text = ok(codec.save(app))
  app.stop()
  open(20, text).stop()
  expect(seen).toEqual([60, 60])
})

test("overdue timers of regions and children fire in the order in which they were due", () => {
  const wait = (ms: number) => f.machine("on", { on: { limit: f.after(ms, "off") }, off: {} })
  const model = f.machine("page", {
    page: parallel({ slow: wait(60), fast: wait(10) })({
      late: child(wait(50)),
      early: child(wait(20)),
    }),
  })
  const codec = persist.tree(model)
  const app = f.actor(model, { clock: clockAt(0) })
  const restore = ok(codec.restore(ok(codec.save(app))))
  app.stop()
  const clock = clockAt(99)
  const next = f.actor(model, { clock, restore })
  const order: string[] = []
  const look = () => {
    const { slow, fast } = next.get().data
    const { late, early } = next.children
    const all = { slow, fast, late: late!.get(), early: early!.get() }
    for (const [name, { state }] of Object.entries(all))
      if (state === "off" && !order.includes(name)) order.push(name)
  }
  next.subscribe(look)
  for (const name of ["late", "early"] as const) next.children[name]!.subscribe(look)
  clock.advance(0)
  expect(order).toEqual(["fast", "early", "late", "slow"])
  expect(clock.pending).toBe(0)
  next.stop()
})

test("an overdue timer still fires when an earlier one stops its neighbour", () => {
  const side = f.machine("on", {
    on: { quick: f.after(10, "off"), slow: f.after(20, "off") },
    off: {},
  })
  const other = f.machine("on", { on: { limit: f.after(30, "off") }, off: {} })
  const model = f.machine("page", { page: parallel({ other, side }) })
  const codec = persist.tree(model)
  const app = f.actor(model, { clock: clockAt(0) })
  const restore = ok(codec.restore(ok(codec.save(app))))
  app.stop()
  const clock = clockAt(99)
  const next = f.actor(model, { clock, restore })
  clock.advance(0)
  expect(next.get().data).toMatchObject({ side: { state: "off" }, other: { state: "off" } })
  next.stop()
})

test("a clock that moved back is saved as it is now", () => {
  const codec = persist.tree(session)
  const app = f.actor(session, { clock: clockAt(5_000) })
  const restore = ok(codec.restore(ok(codec.save(app))))
  app.stop()
  const clock = clockAt(0)
  const next = f.actor(session, { clock, restore })
  clock.advance(50)
  expect(ok(codec.restore(ok(codec.save(next)))).work).toEqual([{ name: "expiry", due: 100 }])
  next.stop()
})

test("a save cannot stop work that never finishes, or name what every object has", () => {
  const model = f.machine("on", {
    on: {
      feed: watch({ each: f.stay() }),
      hold: resource<string>()({ done: f.stay(), fail: "off" }),
      constructor: f.after(10, "off"),
    },
    off: {},
  } as never) as unknown as typeof session
  const codec = persist.tree(model)
  const work = [
    { name: "feed", done: true },
    { name: "hold", done: true },
    { name: "gone", due: 1 },
  ]
  const text = file({ state: "on", work, children: {} })
  const started: string[] = []
  const app = f.actor(model, {
    clock: clockAt(0),
    restore: ok(codec.restore(text)),
    watch: { feed: () => void started.push("feed") },
    tasks: { hold: () => (started.push("hold"), never()), "hold.release": never },
  } as never)
  expect(started.sort()).toEqual(["feed", "hold"])
  expect(ok(codec.save(app))).toBe(
    file({ state: "on", work: [{ name: "constructor", due: 10 }], children: {} }),
  )
  app.stop()
  const placed = position(model, { restore: ok(codec.restore(text)) })
  expect(ok(codec.save(placed))).toBe(file({ state: "on", children: {} }))
})

test("whatever a codec restores, it can save again", () => {
  const codec = persist.tree(session)
  const text =
    '{"version":1,"value":{"state":"active","work":[{"name":"expiry","due":-0}],"children":{}}}'
  const placed = position(session, { restore: ok(codec.restore(text)) })
  expect(ok(codec.save(placed))).toBe(text.replace("-0", "0"))
})

test("a save drops the work of a region that its state does not run", () => {
  const side = f.machine("on", { on: { t: f.after(9, "off") }, off: {} })
  const model = f.machine("rest", {
    rest: { ping: f.stay(), go: "both" },
    both: parallel({ r: side }),
  })
  const codec = persist.tree(model)
  const stale = file({
    state: "rest",
    regions: { r: { work: [{ name: "t", due: 1 }] } },
    children: {},
  })
  const restored = ok(codec.restore(stale))
  expect(restored).not.toHaveProperty("regions")
  // The same work, given to the pure tree without a codec.
  const restore = { ...restored, regions: { r: { work: [{ name: "t", due: 1 }] } } }
  const placed = position(model, { restore })
  if (!placed.is("rest")) throw new Error(placed.state)
  const step = placed.next.ping()
  if (step.status !== "accepted") throw new Error(step.status)
  expect(ok(codec.save(step.position))).toBe(file({ state: "rest", children: {} }))
})

test("nothing starts when a guard throws anywhere below the first subscriber", () => {
  const inner = f.machine("on", { on: {} })
  const when = () => {
    throw new Error("guard")
  }
  const nested = f.machine("up", {
    up: parallel({ inner })({ limit: f.after(5, { when, next: "down" }) }),
    down: {},
  })
  const busy = f.machine("busy", {
    busy: { work: f.task({ done: "over", fail: "over" }) },
    over: {},
  })
  const model = f.machine("page", { page: parallel({ left: busy, right: nested }) })
  let calls = 0
  const work = () => (calls++, never())
  const app = f.actor(model, { run: "observed", children: { left: { tasks: { work } } } })
  expect(() => app.subscribe(() => {})).toThrow("guard")
  expect(calls).toBe(0)
  app.stop()
})

test("a recording in production counts from the clock of the actor", () => {
  const part = f.machine("on", { on: { limit: f.after(50, "off") }, off: {} })
  const model = f.machine("page", { page: { part: child(part) } })
  vi.stubEnv("NODE_ENV", "production")
  try {
    const clock = clockAt(1_000)
    const app = f.actor(model, { clock })
    clock.advance(45)
    const tape = record(app)
    clock.advance(5)
    const recording = tape.toJSON()
    expect(recording.start.children).toMatchObject({
      part: { work: [{ name: "limit", due: 1_050 }] },
    })
    expect(recording.steps).toMatchObject([{ at: 5, in: [["part"]], state: "off" }])
    expect(reproduce(model, recording).status).toBe("same")
    app.stop()
  } finally {
    vi.unstubAllEnvs()
  }
})

test("a key of negative zero names the same run as zero, and explain agrees", () => {
  const model = f.machine(
    { state: "on", data: { n: 0 } },
    {
      on: f.on(f.data<{ n: number }>, {
        set: f.stay((_, n: number) => ({ n })),
        work: f.task({ key: ({ n }) => n, done: f.stay((data) => data), fail: "off" }),
      }),
      off: f.discard,
    },
  )
  const { calls, run: work } = service<void>()
  const app = f.actor(model, { tasks: { work } })
  expect(String(explain(app, { type: "set", data: -0 }))).not.toContain("starts work")
  expect(String(explain(app, { type: "set", data: 1 }))).toContain("starts work")
  app.attempt("set", -0)
  expect(calls).toHaveLength(1)
  app.attempt("set", 1)
  expect(calls).toHaveLength(2)
  app.stop()
})

test("an attached store keeps the order and the times of the timers that a step starts", () => {
  const model = f.machine(
    { state: "open", data: { n: 0 } },
    {
      open: f.on(f.schema(z.strictObject({ n: z.number() })), {
        bump: f.stay(({ n }) => ({ n: n + 1 })),
        first: f.after(10, { key: ({ n }) => n, next: "one" }),
        second: f.after(10, "two"),
        later: f.after(100, { key: ({ n }) => n, next: "one" }),
      }),
      one: f.discard,
      two: f.discard,
    },
  )
  const codec = persist.tree(model)
  const { entries, storage } = shelf()
  const clock = clockAt(0)
  const app = f.actor(model, { clock })
  persist.persister(storage, codec).attach(app, "k")
  // A subscriber that takes its time does not make the save and the actor disagree.
  const leave = app.subscribe(() => clock.advance(5))
  app.attempt("bump")
  leave()
  const text = entries.get("k")!
  expect(text).toBe(ok(codec.save(app)))
  expect(ok(codec.restore(text)).work!.map(({ name }) => name)).toEqual([
    "second",
    "first",
    "later",
  ])
  clock.advance(5)
  expect(app.get().state).toBe("two")
  app.stop()
  // Saving again before anyone subscribes keeps that order too.
  const next = f.actor(model, { run: "observed", restore: ok(codec.restore(text)) })
  expect(ok(codec.save(next))).toBe(text)
  next.stop()
})

test("a region and the state around it can have work that reads the same with a dot", () => {
  const part = f.machine("on", { on: { feed: watch({ each: f.stay() }) } })
  const tip = f.after(5, f.stay())
  const model = f.machine("page", { page: parallel({ r: part })({ "r.feed": tip }) })
  const codec = persist.tree(model)
  let started = 0
  const children = { r: { watch: { feed: () => void started++ } } }
  const clock = clockAt(0)
  const app = f.actor(model, { clock, children })
  clock.advance(5)
  const restore = ok(codec.restore(ok(codec.save(app))))
  expect(restore.work).toEqual([{ name: "r.feed", done: true }])
  app.stop()
  f.actor(model, { clock: clockAt(5), children, restore }).stop()
  expect(started).toBe(2)
})

test("a clock that fails once takes no overdue timer of another actor with it", () => {
  const model = f.machine("on", { on: { close: deadline(() => 5, "off") }, off: {} })
  const inner = clockAt(10)
  let broken = true
  const clock = {
    get now() {
      return inner.now
    },
    schedule(ms: number, fire: () => void) {
      if (broken) throw new Error("no timer left")
      return inner.schedule(ms, fire)
    },
  }
  const onError = vi.fn()
  f.actor(model, { clock, onError }).stop()
  expect(onError).toHaveBeenCalledOnce()
  broken = false
  const app = f.actor(model, { clock })
  inner.advance(0)
  expect(app.get().state).toBe("off")
  app.stop()
})

test("a deadline of negative zero can be saved", () => {
  const model = f.machine("on", { on: { close: deadline(() => -0, "off") }, off: {} })
  const app = f.actor(model, { clock: clockAt(0) })
  expect(ok(persist.tree(model).save(app))).toBe(
    file({ state: "on", work: [{ name: "close", due: 0 }], children: {} }),
  )
  app.stop()
})

test("an attached store follows a child that starts a child of its own", () => {
  const leaf = f.machine("on", { on: { limit: f.after(50, "off") }, off: {} })
  const branch = f.machine("idle", { idle: { open: "up" }, up: { leaf: child(leaf) } })
  const root = f.machine("page", { page: { branch: child(branch) } })
  const codec = persist.tree(root)
  const { entries, storage } = shelf()
  const app = f.actor(root, { clock: clockAt(0) })
  persist.persister(storage, codec).attach(app, "k")
  app.children.branch!.attempt("open")
  expect(entries.get("k")).toBe(ok(codec.save(app)))
  expect(entries.get("k")).toContain('{"name":"limit","due":50}')
  app.stop()
})

test.each(["test", "production"])(
  "a recording in %s replays absolute and relative times",
  (build) => {
    const model = f.machine("on", {
      on: { rest: f.after(1_200, "late"), close: deadline(() => 1_001_150, "early") },
      late: {},
      early: {},
    })
    vi.stubEnv("NODE_ENV", build)
    try {
      const clock = clockAt(1_000_000)
      const app = f.actor(model, { clock })
      clock.advance(1_000)
      const tape = record(app)
      clock.advance(150)
      const recording = JSON.parse(JSON.stringify(tape))
      expect(recording.steps.at(-1)).toMatchObject({ state: "early" })
      expect(reproduce(model, recording).status).toBe("same")
      app.stop()
    } finally {
      vi.unstubAllEnvs()
    }
  },
)

test("a recording cannot stop a stream, or hold malformed work", () => {
  const model = f.machine("on", { on: { feed: watch({ each: f.stay() }) } })
  const root = f.machine("page", { page: { part: child(model) } })
  const recorded = (work: unknown) => ({
    version: 1 as const,
    start: { state: "page", children: { part: { state: "on", work, children: {} } } },
    steps: [],
    dropped: 0,
  })
  const { sim } = reproduce(root, recorded([{ name: "feed", done: true }]) as never)
  expect(sim.children.part!.streams).toHaveLength(1)
  const whole = recorded([])
  const { start } = whole
  for (const broken of [
    recorded([{ name: "feed" }]),
    { ...whole, since: -1 },
    { ...whole, start: { ...start, children: 1 } },
    { ...whole, start: { ...start, children: { part: 1 } } },
    { ...whole, start: { ...start, children: { part: { state: "on", children: null } } } },
  ])
    expect(() => reproduce(root, broken as never)).toThrow("Expected a recording")
})

test("malformed work of a region is rejected, and that of an unknown region is dropped", () => {
  const part = f.machine("on", { on: { limit: f.after(9, "off") }, off: {} })
  const model = f.machine("page", { page: parallel({ r: part }) })
  const codec = persist.tree(model)
  const saved = (regions: unknown) =>
    file({ state: "page", data: { r: { state: "on" } }, regions, children: {} })
  for (const regions of [
    null,
    [],
    { r: 1 },
    { r: { work: [{ name: "limit" }] } },
    { r: { regions: 1 } },
    { r: { limit: { due: 9 } } },
    { r: { work: [{ name: "limit", due: 9 }], extra: 1 } },
  ])
    expect(codec.restore(saved(regions))).toMatchObject({
      status: "invalid",
      issues: [{ path: ["regions"] }],
    })
  expect(ok(codec.restore(saved({ gone: { work: [] } })))).not.toHaveProperty("regions")
})

/** Everything here moves on only while the switch is on, as a new release or the time can do. */
function ruled() {
  const release = { on: false }
  const Count = f.schema(z.strictObject({ n: z.number() }))
  const changed = f.machine(
    { state: "before", data: { n: 1 } },
    {
      open: group(
        {
          before: f.on(Count, {
            moves: when(
              () => release.on,
              f.to("after", ({ n }: { n: number }) => ({ n: n + 1 })),
            ),
          }),
          after: f.on(Count, {}),
        },
        {
          charge: f.task(f.data<undefined>, { input: "n", done: "closed", fail: "closed" }),
          limit: f.after(10, { key: ({ n }) => n, next: "closed" }),
        },
      ),
      closed: f.discard,
    },
  )
  const left = f.machine("before", {
    open: group(
      { before: { out: when(() => release.on, "outside") }, after: {} },
      { charge: f.task({ done: "closed", fail: "closed" }), limit: f.after(10, "closed") },
    ),
    outside: { back: when(() => release.on, "after") },
    closed: {},
  })
  return { release, machines: { changed, left } }
}
test.each([
  ["changes the key of the work", "changed"],
  ["leaves the group and comes back", "left"],
] as const)("a rule that %s during a restore starts the work again", (_, name) => {
  const { release, machines } = ruled()
  const side = machines[name] as typeof machines.left
  const both = f.machine("page", { page: parallel({ side }) })
  for (const model of [side, both] as (typeof side)[]) {
    release.on = false
    const codec = persist.tree(model)
    const { calls, run } = service<undefined>()
    const own = { tasks: { charge: run } }
    const services = (model === side ? own : { children: { side: own } }) as object
    const app = f.actor(model, { clock: clockAt(0), ...services } as never)
    const text = ok(codec.save(app))
    app.stop()
    release.on = true
    const clock = clockAt(8)
    const next = f.actor(model, {
      clock,
      restore: ok(codec.restore(text)),
      ...services,
    } as never) as typeof app
    expect(calls).toHaveLength(2)
    expect(calls[1]!.runId).not.toBe(calls[0]!.runId)
    expect(ok(codec.save(next))).toContain('"due":18')
    // A position carries nothing over, so an actor starts the work.
    expect(ok(codec.save(position(model, { restore: ok(codec.restore(text)) })))).not.toContain(
      "due",
    )
    next.stop()
  }
})

test("timers with the same time keep their order, whatever their names", () => {
  // An object lists this name before any other.
  const first = "1"
  const model = f.machine(
    { state: "open", data: { n: 0 } },
    {
      open: f.on(f.schema(z.strictObject({ n: z.number() })), {
        bump: f.stay(({ n }) => ({ n: n + 1 })),
        [first]: f.after(10, { key: ({ n }) => n, next: "one" }),
        second: f.after(10, "two"),
      }),
      one: f.discard,
      two: f.discard,
    },
  )
  const codec = persist.tree(model)
  const app = f.actor(model, { clock: clockAt(0) })
  app.attempt("bump")
  const clock = clockAt(0)
  const next = f.actor(model, { clock, restore: ok(codec.restore(ok(codec.save(app)))) })
  clock.advance(10)
  expect(next.get().state).toBe("two")
  next.stop()
  app.stop()
})

test("a pure step in a region keeps the work that a group of this region shares", () => {
  const side = f.machine("one", {
    pair: group({ one: { turn: "two" }, two: {} }, { limit: f.after(50, "off") }),
    off: {},
  })
  const model = f.machine("page", { page: parallel({ side }) })
  const codec = persist.tree(model)
  const app = f.actor(model, { clock: clockAt(0) })
  const step = position(model, { restore: ok(codec.restore(ok(codec.save(app)))) }).next.turn()
  if (step.status !== "accepted") throw new Error(step.status)
  app.attempt("turn")
  expect(ok(codec.save(step.position))).toBe(ok(codec.save(app)))
  app.stop()
})

test("entering a state again starts the work of its regions, whatever data it carries", () => {
  // One round out and back, since a rule that always holds would never end.
  let rounds = 0
  const side = f.machine("on", { on: { limit: f.after(10, "off") }, off: {} })
  const states = {
    page: parallel({ side })({
      again: f.to("page", (data: object) => data),
      out: when(
        () => rounds-- > 0,
        f.to("away", (data: object) => ({ data })),
      ),
    }),
    away: f.on(f.schema(z.object({ data: z.any() })), {
      back: when(
        () => true,
        f.to("page", ({ data }: { data: object }) => data),
      ),
    }),
  }
  const model = f.machine("page", states as never) as never
  const codec = persist.tree(model)
  const app = f.actor(model, { clock: clockAt(0) } as never)
  const restore = ok(codec.restore(ok(codec.save(app as never))))
  app.stop()
  rounds = 1
  const next = f.actor(model, { clock: clockAt(8), restore } as never)
  expect(ok(codec.save(next as never))).toContain('"due":18')
  rounds = 1
  expect(ok(codec.save(position(model, { restore } as never)))).not.toContain("due")
  type Placed = { next: { again(): { position: never } } }
  const placed = position(model, { restore } as never) as unknown as Placed
  expect(ok(codec.save(placed as never))).toContain('"due":10')
  expect(ok(codec.save(placed.next.again().position))).not.toContain("due")
})
