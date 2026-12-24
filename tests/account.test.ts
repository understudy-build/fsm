import { expect, expectTypeOf, test } from "vitest"

import { account, loadAccount, type Permissions } from "../examples/account.js"
import { type EventOf, actor, after, to, machine, on, data, stay, task } from "../src/index.js"
import { explore, simulate, virtualClock } from "../src/verify.js"
import { waitFor } from "../src/workflow.js"
import { record } from "./record.js"

const load = { type: "load", data: { user: "Ada", team: "A" } } as const
const change = { type: "switchTeam", data: { team: "B" } } as const
const profile = { name: "Ada" }
const permissions = ["read"] as const

function start() {
  const clock = virtualClock()
  const profiles: AbortSignal[] = []
  const requests: {
    team: string
    signal: AbortSignal
    result: PromiseWithResolvers<Permissions>
  }[] = []
  const person = Promise.withResolvers<typeof profile>()
  const app = loadAccount(
    {
      profile(user, { signal }) {
        expectTypeOf(user).toEqualTypeOf<string>()
        profiles.push(signal)
        return person.promise
      },
      permissions(team, { signal }) {
        const result = Promise.withResolvers<Permissions>()
        requests.push({ team, signal, result })
        return result.promise
      },
    },
    { clock },
  )
  const sim = simulate(account)
  function send(event: EventOf<typeof app>) {
    app.attempt(event)
    sim.send(event)
    expect(app.get()).toEqual(sim.get())
  }
  send(load)
  return { app, sim, send, clock, person, profiles, requests }
}

test("a completed profile stays spent across progress and team changes while permissions restart alone", async () => {
  const { app, sim, send, clock, person, profiles, requests } = start()
  expect(sim.pending.map((job) => job.name)).toEqual(["profile", "permissions"])
  const old = sim.job("permissions")
  expect(old.input).toBe("A")
  clock.advance(500)
  sim.advance(500)
  expect(app.get()).toEqual({ state: "loading", data: { ...load.data, slow: true } })
  const committed = Promise.withResolvers<void>()
  const leave = app.subscribe((s) => {
    if (s.state === "loading" && s.data.profile) committed.resolve()
  })
  sim.job("profile").resolve(profile)
  person.resolve(profile)
  await committed.promise
  leave()
  expect(app.get()).toEqual(sim.get())
  send(change)
  expect(profiles).toHaveLength(1)
  expect(requests.map((r) => r.team)).toEqual(["A", "B"])
  expect(requests[0]!.signal.aborted).toBe(true)
  expect(old.resolve(["write"])).toBe(false)
  expect(sim.pending.map((job) => job.name)).toEqual(["permissions"])
  expect(sim.next).toBe(2000)
  expect(clock.pending).toBe(1)
  requests[0]!.result.resolve(["write"])
  requests[1]!.result.resolve(permissions)
  sim.job("permissions").resolve(permissions)
  expect(await waitFor(app, "ready")).toEqual(sim.get())
  expect(app.get()).toEqual({ state: "ready", data: { profile, permissions } })
  expect(clock.pending).toBe(0)
  expect(simulate(account, sim.trace).get()).toEqual(app.get())
  app.stop()
})

test("switching teams after permissions arrive discards only that result and restarts its spent task", async () => {
  const { app, sim, send, clock, profiles, requests, person } = start()
  const first = Promise.withResolvers<void>()
  const leave = app.subscribe((s) => {
    if (s.state === "loading" && s.data.permissions) first.resolve()
  })
  requests[0]!.result.resolve(["write"])
  sim.job("permissions").resolve(["write"])
  await first.promise
  leave()
  expect(app.get()).toEqual(sim.get())
  expect(sim.pending.map((job) => job.name)).toEqual(["profile"])
  send(change)
  expect(app.get()).toEqual({ state: "loading", data: { user: "Ada", team: "B", slow: false } })
  expect(profiles).toHaveLength(1)
  expect(profiles[0]!.aborted).toBe(false)
  expect(requests.map((r) => r.team)).toEqual(["A", "B"])
  requests[1]!.result.resolve(permissions)
  sim.job("permissions").resolve(permissions)
  person.resolve(profile)
  sim.job("profile").resolve(profile)
  expect(await waitFor(app, "ready")).toEqual(sim.get())
  expect(clock.pending).toBe(0)
  app.stop()
})

test("re-entry cancels both old jobs and the old deadline, exit cancels both replacements", async () => {
  const { app, sim, send, clock, profiles, requests } = start()
  const old = sim.pending
  clock.advance(1000)
  sim.advance(1000)
  send(load)
  expect(old.every((job) => job.signal.aborted)).toBe(true)
  expect(profiles.map((s) => s.aborted)).toEqual([true, false])
  expect(requests.map((r) => r.signal.aborted)).toEqual([true, false])
  requests[0]!.result.reject(new Error("late"))
  await new Promise<void>((resolve) => setImmediate(resolve))
  clock.advance(1000)
  sim.advance(1000)
  expect(app.get()).toEqual(sim.get())
  expect(app.get().state).toBe("loading")
  send({ type: "cancel" })
  expect(profiles[1]!.aborted).toBe(true)
  expect(requests[1]!.signal.aborted).toBe(true)
  expect(clock.pending).toBe(0)
  expect(sim.pending).toEqual([])
  app.stop()
})

test("either service can fail or arrive first, and a shared timeout wins against a late sibling", () => {
  const sim = simulate(account)
  for (const name of ["profile", "permissions"] as const) {
    sim.send(load)
    sim.job(name).reject("offline")
    expect(sim.get()).toEqual({ state: "failed", data: { reason: name } })
    expect(sim.pending).toHaveLength(0)
  }
  sim.send(load)
  sim.job("permissions").resolve([])
  const old = sim.job("profile")
  sim.advance(2000)
  expect(old.resolve(profile)).toBe(false)
  expect(sim.get()).toEqual({ state: "failed", data: { reason: "timeout" } })
  const report = explore(account, {
    events: [load],
    tasks: { profile: [{ value: profile }], permissions: [{ value: permissions }] },
    invariants: {
      order: ({ steps, get }) =>
        !(get().state === "ready" && steps[1]?.event.type === "permissions.done"),
    },
    depth: 3,
  })
  if (report.status !== "broken") throw Error("missed the permissions-first schedule")
  expect(simulate(account, report.trace).get()).toEqual({
    state: "ready",
    data: { profile, permissions },
  })
})

test("a pause cancels one pending read, lets a write finish and keeps spent jobs spent", async () => {
  const m = machine("busy", {
    busy: {
      read: task({ done: stay(() => {}), fail: "failed" }),
      write: task({ onUnsubscribe: "finish", done: stay(() => {}), fail: "failed" }),
    },
    failed: {},
  })
  const reads: AbortSignal[] = []
  const writes: AbortSignal[] = []
  const result = Promise.withResolvers<void>()
  const saved = Promise.withResolvers<void>()
  const loaded = Promise.withResolvers<void>()
  const app = actor(
    record(m, ({ event }) => {
      if (event.type === "write.done") saved.resolve()
      if (event.type === "read.done") loaded.resolve()
    }),
    {
      run: "observed",
      tasks: {
        read(_, { signal }) {
          reads.push(signal)
          return result.promise
        },
        write(_, { signal }) {
          writes.push(signal)
          return result.promise
        },
      },
    },
  )
  const sim = simulate(m)
  const unmount = app.subscribe(() => {})
  const read = sim.job("read")
  const write = sim.job("write")
  sim.pause()
  unmount()
  expect([reads[0]!.aborted, read.signal.aborted]).toEqual([true, true])
  expect([writes[0]!.aborted, write.signal.aborted]).toEqual([false, false])
  write.resolve()
  result.resolve()
  await saved.promise
  expect(sim.pending).toEqual([])
  expect(reads).toHaveLength(1)
  sim.resume()
  const leave = app.subscribe(() => {})
  expect(sim.pending.map((job) => job.name)).toEqual(["read"])
  expect(reads).toHaveLength(2)
  sim.job("read").resolve()
  await loaded.promise
  leave()
  sim.pause()
  sim.resume()
  app.subscribe(() => {})
  expect([reads.length, writes.length]).toEqual([2, 1])
  expect(sim.pending).toEqual([])
  expect(simulate(m, sim.trace).pending).toEqual([])
  app.stop()
})

test("a queued timer from a replaced key or visit cannot land on the new activation", () => {
  const timer = machine(
    { state: "open", data: { id: 1 } },
    {
      open: on(data<{ id: number }>, {
        increment: stay(({ id }) => ({ id: id + 1 })),
        refresh: stay(({ id }) => ({ id })),
        replace: to("open", ({ id }) => ({ id })),
        due: after(10, { key: ({ id }) => id, next: "expired" }),
      }),
      expired: {},
    },
  )
  const clock = virtualClock()
  const app = actor(timer, { clock })
  const leave = app.subscribe(() => {
    leave()
    app.attempt("increment")
    clock.advance(10)
  })
  app.attempt("refresh")
  expect(app.get()).toEqual({ state: "open", data: { id: 2 } })
  const again = app.subscribe(() => {
    again()
    app.attempt("replace")
    clock.advance(10)
  })
  app.attempt("refresh")
  expect(app.get()).toEqual({ state: "open", data: { id: 2 } })
  clock.advance(10)
  expect(app.get()).toEqual({ state: "expired" })
  app.stop()
})

test("selected inputs restart independently, including a missing field, unless a key overrides them", () => {
  const m = machine(
    { state: "open", data: {} },
    {
      open: on(data<{ team?: string }>, {
        change: stay((_, fields: { team?: string }) => ({
          ...(fields.team && { team: fields.team }),
        })),
        read: task({ input: "team", done: "closed", fail: "closed" }),
        write: task({ input: "team", key: () => 0, done: "closed", fail: "closed" }),
        stream: task({ key: () => 0, done: "closed", fail: "closed" }),
      }),
      closed: {},
    },
  )
  const sim = simulate(m)
  const write = sim.job("write")
  const stream = sim.job("stream")
  const missing = sim.job("read")
  expect(missing.input).toBeUndefined()
  sim.send("change", { team: "B" })
  expect(missing.resolve()).toBe(false)
  const current = sim.job("read")
  expect(current.input).toBe("B")
  sim.send("change", { team: "B" })
  expect(current.signal.aborted).toBe(false)
  sim.send("change", {})
  expect(current.signal.aborted).toBe(true)
  expect(sim.job("read").input).toBeUndefined()
  expect(stream.signal.aborted).toBe(false)
  expect(write.resolve()).toBe(true)
  expect(sim.get()).toEqual({ state: "closed" })
})

test("a write with a fixed key finishes its entry draft while edits replace the selected read", async () => {
  const editor = machine(
    { state: "saving", data: { draft: "A" } },
    {
      saving: on(data<{ draft: string }>, {
        edit: stay((_, { draft }: { draft: string }) => ({ draft })),
        suggest: task({ input: "draft", done: "idle", fail: "failed" }),
        save: task({ input: "draft", key: () => 0, done: "idle", fail: "failed" }),
      }),
      idle: {},
      failed: {},
    },
  )
  const writes: string[] = []
  const reads: string[] = []
  const save = Promise.withResolvers<void>()
  const app = actor(editor, {
    tasks: {
      suggest(draft) {
        reads.push(draft)
        return new Promise<void>(() => {})
      },
      save(draft) {
        writes.push(draft)
        return save.promise
      },
    },
  })
  const edit = app.view.send.edit!
  edit({ draft: "B" })
  edit({ draft: "B" })
  expect(reads).toEqual(["A", "B"])
  expect(writes).toEqual(["A"])
  save.resolve()
  expect(await waitFor(app, "idle")).toEqual({ state: "idle" })
  app.stop()
})
