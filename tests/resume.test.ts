import { expect, test } from "vitest"
import * as z from "zod"

import { batch, deadline, debounce, resource } from "../src/activities.js"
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
  expect(restore.work).toEqual({ expiry: { due: 100 }, tip: { due: 10 } })
  const moved = position(model, { restore }).next as Record<string, () => unknown>
  const step = moved.next!() as { position: Parameters<typeof codec.save>[0] }
  const stored = ok(codec.restore(ok(codec.save(step.position))))
  expect(stored).toMatchObject({ state: "review", work: { expiry: { due: 100 } } })
  expect(stored.work).not.toHaveProperty("tip")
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
  expect(ok(codec.restore(ok(codec.save(step.position)))).work).toEqual({
    "right.limit": { due: 50 },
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
  const renamed = file({ state: "active", work: { timeout: { due: 1 } }, children: {} })
  expect(codec.restore(renamed).status).toBe("ok")
  const broken = [null, [], 1, { a: null }, { a: {} }, { a: { due: "1" } }, { a: { id: "" } }]
  for (const work of [...broken, { a: { done: false } }, { a: { due: 1, id: "x" } }])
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
  const entries = new Map<string, string>()
  const storage: persist.SyncStorage = {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, value),
  }
  const store = persist.persister(storage, persist.tree(model))
  const seen: unknown[] = []
  let answer: (value: number) => void = () => {}
  const app = f.actor(model, {
    tasks: {
      send(_, { runId }) {
        seen.push(JSON.parse(entries.get("k")!).value.work, { send: { id: runId } })
        return new Promise<number>((resolve) => (answer = resolve))
      },
    },
  })
  store.attach(app, "k")
  app.attempt("go")
  expect(seen).toHaveLength(2)
  expect(seen[0]).toEqual(seen[1])
  answer(1)
  await expect
    .poll(() => JSON.parse(entries.get("k")!).value.work)
    .toEqual({ send: { done: true } })
  app.stop()
})

test("an attached store learns of work that starts with the first subscriber", () => {
  const paired = f.machine("both", { both: parallel({ left: upload, right: upload }) })
  const entries = new Map<string, string>()
  const storage: persist.SyncStorage = {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, value),
  }
  const saved = () => JSON.parse(entries.get("k")!).value.work
  const clock = clockAt(0)

  const { calls, run: save } = service<void>()
  const children = { left: { tasks: { save } }, right: { tasks: { save } } }
  const both = f.actor(paired, { run: "observed", clock, children })
  persist.persister(storage, persist.tree(paired)).attach(both, "k")
  both.subscribe(() => {})
  expect(saved()).toMatchObject({
    "left.save": { id: calls[0]!.runId },
    "right.save": { id: calls[1]!.runId },
  })
  both.stop()
  entries.clear()

  // The send selects the work, while nothing starts before someone subscribes.
  const app = f.actor(checkout, { run: "observed", tasks: { charge: save } })
  app.attempt("pay", { cents: 5 })
  persist.persister(storage, persist.tree(checkout)).bind("k").attach(app, { moved: false })
  expect(entries.size).toBe(0)
  app.subscribe(() => {})
  expect(saved()).toEqual({ charge: { id: calls[2]!.runId } })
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
