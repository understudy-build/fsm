// @vitest-environment happy-dom
import { it, expect } from "vitest"
import { act, fireEvent, render } from "@testing-library/react"
import { StrictMode } from "react"
import * as f from "@local/fsm"
import { Directory, directory } from "./subset.js"
import { loadAccount } from "./account.js"
import { parallel } from "./evolution.js"

const input = { user: "Eli", team: "A" }
const name = { name: "Eli" }
const found = { _tag: "done", value: name }
const cancelled = { _tag: "cancelled" }
function jobs() {
  const profile = Promise.withResolvers<typeof name>()
  const permissions = Promise.withResolvers<readonly ("read" | "write")[]>()
  const audit = Promise.withResolvers<void>()
  const tasks: f.TasksOf<typeof directory> = {
    profile: () => profile.promise,
    permissions: () => permissions.promise,
    audit: () => audit.promise,
  }
  return { profile, permissions, audit, tasks }
}

it("destructures stable promises and waits for a subset while audit is still pending", async () => {
  const { tasks, profile, permissions, audit } = jobs()
  const app = f.actor(directory, { tasks }).start()
  const run = app.at("idle")!.load(input)
  const { profile: person, permissions: rights } = run
  expect(person).toBe(run.profile)
  expect(rights).toBe(run.permissions)
  let finished = false
  void run.then(() => {
    finished = true
  })
  const pair = Promise.all([person, rights])
  profile.resolve(name)
  expect(await person).toEqual(found)
  permissions.resolve(["read"])
  const values = await pair
  expect(values).toEqual([found, { _tag: "done", value: ["read"] }])
  expect(finished).toBe(false)
  audit.resolve()
  const all = await run
  expect(all).toEqual({
    profile: found,
    permissions: values[1],
    audit: { _tag: "done", value: undefined },
  })
  expect(all.profile).toBe(await person)
  expect(all.permissions).toBe(await rights)
  app.stop()
})

it("preserves fulfilled jobs and closes a non-cooperative sibling after failure", async () => {
  const { tasks, profile, permissions } = jobs()
  const app = f.actor(directory, { tasks }).start()
  const run = app.at("idle")!.load(input)
  profile.resolve(name)
  await run.profile
  permissions.reject("offline")
  expect(await run).toEqual({
    profile: found,
    permissions: { _tag: "failed", error: "offline" },
    audit: cancelled,
  })
  expect(app.get()._tag).toBe("failed")
  app.stop()
})

it("keeps selections available on stale and refused calls", async () => {
  const { tasks } = jobs()
  const app = f.actor(directory, { tasks }).start()
  const { load } = app.at("idle")!
  const empty = load({ ...input, user: "" })
  expect(await empty.profile).toEqual({ _tag: "refused", reason: "missing user" })
  const run = load(input)
  expect(await load(input).profile).toEqual({ _tag: "stale" })
  app.stop()
  expect(await run.profile).toEqual({ _tag: "stopped" })
})

it("never delivers a replacement's results to the previous run", async () => {
  const a = jobs(),
    b = jobs()
  const app = f
    .actor(directory, {
      tasks: {
        ...a.tasks,
        profile: (user) => (user === "Eli" ? a.profile.promise : b.profile.promise),
      },
    })
    .start()
  const old = app.at("idle")!.load(input)
  const next = app.at("loading")!.load({ ...input, user: "Ana" })
  expect(await old).toEqual({ profile: cancelled, permissions: cancelled, audit: cancelled })
  a.profile.resolve(name)
  b.profile.resolve({ name: "Ana" })
  expect(await next.profile).toEqual({ _tag: "done", value: { name: "Ana" } })
  app.at("loading")!.cancel()
  expect((await next).permissions).toEqual(cancelled)
  app.stop()
})

it("preserves explicit workflow settlement when the team changes", async () => {
  const { tasks, profile } = jobs()
  const next = Promise.withResolvers<readonly "read"[]>()
  const app = loadAccount({
    profile: tasks.profile,
    permissions: (team) => (team === "B" ? next.promise : new Promise(() => {})),
  })
  const run = app.at("idle")!.load(input)
  app.at("loading")!.switchTeam({ team: "B" })
  expect(await run.permissions).toEqual(cancelled)
  profile.resolve(name)
  expect(await run.profile).toEqual(found)
  next.resolve(["read"])
  expect(await run).toEqual({ _tag: "ready", profile: name, permissions: ["read"] })
  app.stop()
})

it("renders the profile before permissions and leaves audit running", async () => {
  const { tasks, profile, permissions } = jobs()
  const ui = render(
    <StrictMode>
      <Directory tasks={tasks} />
    </StrictMode>,
  )
  fireEvent.click(ui.getByRole("button", { name: "Load account" }))
  await act(async () => {
    profile.resolve(name)
  })
  expect(ui.getByRole("status", { name: "Profile" }).textContent).toBe("Eli")
  expect(ui.getByRole("status", { name: "Permissions" }).textContent).toBe("Pending")
  await act(async () => {
    permissions.resolve(["read"])
  })
  expect(ui.getByRole("status", { name: "Permissions" }).textContent).toBe("read")
  ui.unmount()
})

it("settles a conditional task skipped on entry without invoking it", async () => {
  const model = f.machine("idle", {
    idle: { go: "busy" },
    busy: {
      optional: f.task({ when: () => false, done: "idle", fail: "idle" }),
      other: f.task({ done: "idle", fail: "idle" }),
    },
  })
  const app = f
    .actor(model, {
      tasks: {
        optional: async () => {
          throw Error("unexpected")
        },
        other: () => new Promise(() => {}),
      },
    })
    .start()
  const run = app.at("idle")!.go()
  expect(await run.optional).toEqual({ _tag: "skipped" })
  app.stop()
  expect((await run).other).toEqual({ _tag: "stopped" })
})

it("reports completed work even when its result transition is refused", async () => {
  const model = f.machine("idle", {
    idle: { go: "busy" },
    busy: {
      read: f.task<string>()({ done: f.to("ready", () => f.refuse("obsolete")), fail: "idle" }),
    },
    ready: {},
  })
  const app = f.actor(model, { tasks: { read: async () => "ok" } }).start()
  const run = app.at("idle")!.go()
  expect(await run.read).toEqual({ _tag: "done", value: "ok" })
  expect(app.get()._tag).toBe("busy")
  app.stop()
})
it("reports a completed task that changes its own restart key", async () => {
  const model = f.machine("idle", {
    idle: { go: "busy" },
    busy: f.state<{ key: string }>()({
      read: f.task<string>()({ input: "key", done: f.stay(() => ({ key: "next" })), fail: "idle" }),
    }),
  })
  const app = f
    .actor(model, {
      tasks: { read: (key) => (key === "next" ? new Promise(() => {}) : Promise.resolve("first")) },
    })
    .start()
  const run = app.at("idle")!.go({ key: "start" })
  expect(await run.read).toEqual({ _tag: "done", value: "first" })
  expect(app.get()).toEqual({ _tag: "busy", key: "next" })
  app.stop()
})

it.each(["then", "catch", "finally"])("rejects a task named %s during machine construction", (name) => {
  const job = f.task({ done: "idle", fail: "idle" })
  expect(() => f.machine("idle", { idle: { go: "busy" }, busy: { [name]: job } })).toThrow(
    `Task "${name}" conflicts with a Promise method`,
  )
})

it("supports ordinary events named like Promise methods", () => {
  const model = f.machine("idle", {
    idle: { catch: "end" },
    end: { finally: "idle" },
  })
  const app = f.actor(model)
  app.at("idle")!.catch()
  app.at("end")!.finally()
  expect(app.get()._tag).toBe("idle")
})

it("exposes ordinary native Promise behavior alongside named jobs", async () => {
  const { tasks, profile, permissions, audit } = jobs()
  const app = f.actor(directory, { tasks }).start()
  const run = app.at("idle")!.load(input)
  expect(run).toBeInstanceOf(Promise)
  expect(Object.keys(run).sort()).toEqual(["audit", "permissions", "profile"])
  const order: string[] = []
  const chained = run
    .then((result) => result.permissions)
    .catch(() => {
      throw Error("unexpected rejection")
    })
    .finally(() => {
      order.push("finished")
    })
  permissions.resolve(["write"])
  expect(await run.permissions).toEqual({ _tag: "done", value: ["write"] })
  expect(order).toEqual([])
  audit.resolve()
  profile.resolve(name)
  expect(await chained).toBe((await run).permissions)
  expect(order).toEqual(["finished"])
  app.stop()
})

it("handles task names inherited from Object without replacing the Promise prototype", async () => {
  const task = f.task({ done: f.stay(() => ({})), fail: "idle" })
  const model = f.machine("idle", {
    idle: { load: "busy" },
    busy: { ["__proto__"]: task, constructor: task },
  })
  const app = f
    .actor(model, { tasks: { ["__proto__"]: async () => {}, constructor: async () => {} } })
    .start()
  const run = app.at("idle")!.load()
  expect(Object.getPrototypeOf(run)).toBe(Promise.prototype)
  const results = await run.finally(() => {})
  expect(results.constructor).toBe(await run.constructor)
  expect(results["__proto__"]).toBe(await run["__proto__"])
  app.stop()
})

it("renders permissions independently when they arrive before the profile", async () => {
  const { tasks, permissions } = jobs()
  const ui = render(<Directory tasks={tasks} />)
  fireEvent.click(ui.getByRole("button", { name: "Load account" }))
  await act(async () => {
    permissions.resolve(["write"])
  })
  expect(ui.getByRole("status", { name: "Permissions" }).textContent).toBe("write")
  expect(ui.getByRole("status", { name: "Profile" }).textContent).toBe("Unknown")
  ui.unmount()
})

it("the aggregate shares each individual outcome", async () => {
  const lookup = Promise.withResolvers<void>()
  const app = f
    .actor(parallel, { tasks: { lookup: () => lookup.promise, audit: async () => {} } })
    .start()
  const run = app.at("idle")!.search()
  expect(await run.audit).toEqual({ _tag: "done", value: undefined })
  expect(app.get()._tag).toBe("loading")
  lookup.resolve()
  expect(await run.lookup).toBe((await run).lookup)
  app.stop()
})

it("keys a lone task by name and hands out the same outcome", async () => {
  const model = f.machine("idle", {
    idle: { go: "saving" },
    saving: { save: f.task<number>()({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { save: async () => 1 } }).start()
  const run = app.at("idle")!.go()
  const results = await run
  expect(results).toEqual({ save: { _tag: "done", value: 1 } })
  expect(results.save).toBe(await run.save)
  app.stop()
})
