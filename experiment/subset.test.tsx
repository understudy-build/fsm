import { act, fireEvent, render } from "@testing-library/react"
import * as f from "@understudy-build/fsm"
import { waitFor } from "@understudy-build/fsm/workflow"
import { StrictMode } from "react"
// @vitest-environment happy-dom
import { it, expect } from "vitest"

import { loadAccount, loaded } from "./account.js"
import { parallel } from "./evolution.js"
import { Directory, directory } from "./subset.js"

const input = { user: "Eli", team: "A" }
const name = { name: "Eli" }
const found = { status: "done", value: name }
const cancelled = { status: "cancelled" }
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
  const app = f.actor(directory, { tasks })
  const run = app.view.send.load!(input)
  const { profile: person, permissions: rights } = run.tasks
  expect(person).toBe(run.tasks.profile)
  expect(rights).toBe(run.tasks.permissions)
  let finished = false
  void run.settled.then(() => {
    finished = true
  })
  const pair = Promise.all([person, rights])
  profile.resolve(name)
  expect(await person).toEqual(found)
  permissions.resolve(["read"])
  const values = await pair
  expect(values).toEqual([found, { status: "done", value: ["read"] }])
  expect(finished).toBe(false)
  audit.resolve()
  const all = await run.settled
  expect(all).toEqual({
    profile: found,
    permissions: values[1],
    audit: { status: "done", value: undefined },
  })
  expect(all.profile).toBe(await person)
  expect(all.permissions).toBe(await rights)
  app.stop()
})

it("preserves fulfilled jobs and closes a non-cooperative sibling after failure", async () => {
  const { tasks, profile, permissions } = jobs()
  const app = f.actor(directory, { tasks })
  const run = app.view.send.load!(input)
  profile.resolve(name)
  await run.tasks.profile
  permissions.reject("offline")
  expect(await run.settled).toEqual({
    profile: found,
    permissions: { status: "failed", error: "offline" },
    audit: cancelled,
  })
  expect(app.get().state).toBe("failed")
  app.stop()
})

it("keeps selections available on stale and refused calls", async () => {
  const { tasks } = jobs()
  const app = f.actor(directory, { tasks })
  const { load } = app.view.send
  const empty = load({ ...input, user: "" })
  expect(await empty.tasks.profile).toEqual({ status: "refused", reason: "missing user" })
  const run = load(input)
  expect(await load(input).tasks.profile).toEqual({ status: "stale" })
  app.stop()
  expect(await run.tasks.profile).toEqual({ status: "stopped" })
})

it("never delivers a replacement's results to the previous run", async () => {
  const a = jobs(),
    b = jobs()
  const app = f.actor(directory, {
    tasks: {
      ...a.tasks,
      profile: (user) => (user === "Eli" ? a.profile.promise : b.profile.promise),
    },
  })
  const old = app.view.send.load!(input)
  const next = app.view.send.load!({ ...input, user: "Ana" })
  expect(await old.settled).toEqual({
    profile: cancelled,
    permissions: cancelled,
    audit: cancelled,
  })
  a.profile.resolve(name)
  b.profile.resolve({ name: "Ana" })
  expect(await next.tasks.profile).toEqual({ status: "done", value: { name: "Ana" } })
  app.view.send.cancel!()
  expect((await next.settled).permissions).toEqual(cancelled)
  app.stop()
})

it("preserves explicit workflow settlement when the team changes", async () => {
  const { tasks, profile } = jobs()
  const next = Promise.withResolvers<readonly "read"[]>()
  const app = loadAccount({
    profile: tasks.profile,
    permissions: (team) => (team === "B" ? next.promise : new Promise(() => {})),
  })
  const run = app.view.send.load!(input)
  const finished = waitFor(run, loaded)
  app.view.send.switchTeam!({ team: "B" })
  expect(await run.tasks.permissions).toEqual(cancelled)
  profile.resolve(name)
  expect(await run.tasks.profile).toEqual(found)
  next.resolve(["read"])
  expect(await finished).toEqual({
    status: "done",
    state: "ready",
    data: { profile: name, permissions: ["read"] },
  })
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
  const app = f.actor(model, {
    tasks: {
      optional: async () => {
        throw Error("unexpected")
      },
      other: () => new Promise(() => {}),
    },
  })
  const run = app.view.send.go!()
  expect(await run.tasks.optional).toEqual({ status: "skipped" })
  app.stop()
  expect((await run.settled).other).toEqual({ status: "stopped" })
})

it("reports completed work even when its result transition is refused", async () => {
  const model = f.machine("idle", {
    idle: { go: "busy" },
    busy: {
      read: f.task(f.data<string>, {
        done: f.to("ready", () => f.refuse("obsolete")),
        fail: "idle",
      }),
    },
    ready: {},
  })
  const app = f.actor(model, { tasks: { read: async () => "ok" } })
  const run = app.view.send.go!()
  expect(await run.tasks.read).toEqual({ status: "done", value: "ok" })
  expect(app.get().state).toBe("busy")
  app.stop()
})
it("reports a completed task that changes its own restart key", async () => {
  const model = f.machine("idle", {
    idle: { go: "busy" },
    busy: f.on(f.data<{ key: string }>, {
      read: f.task(f.data<string>, {
        input: "key",
        done: f.stay(() => ({ key: "next" })),
        fail: "idle",
      }),
    }),
  })
  const app = f.actor(model, {
    tasks: { read: (key) => (key === "next" ? new Promise(() => {}) : Promise.resolve("first")) },
  })
  const run = app.view.send.go!({ key: "start" })
  expect(await run.tasks.read).toEqual({ status: "done", value: "first" })
  expect(app.get()).toEqual({ state: "busy", data: { key: "next" } })
  app.stop()
})

it("names a task after a Promise method like any other", async () => {
  // oxlint-disable-next-line unicorn/no-thenable -- A task may take any name.
  const name = "then"
  const model = f.machine("idle", {
    idle: { go: "busy" },
    busy: { [name]: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { [name]: async () => {} } })
  const step = await app.view.send.go!()
  expect(step.status).toBe("accepted")
  expect(await step.tasks.then).toEqual({ status: "done", value: undefined })
  app.stop()
})

it("supports ordinary events named like Promise methods", () => {
  const model = f.machine("idle", {
    idle: { catch: "end" },
    end: { finally: "idle" },
  })
  const app = f.actor(model)
  app.view.send.catch!()
  app.view.send.finally!()
  expect(app.get().state).toBe("idle")
})

it("handles task names inherited from Object", async () => {
  const task = f.task({ done: f.stay(() => {}), fail: "idle" })
  const model = f.machine("idle", {
    idle: { load: "busy" },
    busy: { ["__proto__"]: task, constructor: task },
  })
  const app = f.actor(model, {
    tasks: { ["__proto__"]: async () => {}, constructor: async () => {} },
  })
  const run = app.view.send.load!()
  const results = await run.settled
  expect(results.constructor).toBe(await run.tasks.constructor)
  expect(results["__proto__"]).toBe(await run.tasks["__proto__"])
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
  const app = f.actor(parallel, { tasks: { lookup: () => lookup.promise, audit: async () => {} } })
  const run = app.view.send.search!()
  expect(await run.tasks.audit).toEqual({ status: "done", value: undefined })
  expect(app.get().state).toBe("loading")
  lookup.resolve()
  expect(await run.tasks.lookup).toBe((await run.settled).lookup)
  app.stop()
})

it("keys a lone task by name and hands out the same outcome", async () => {
  const model = f.machine("idle", {
    idle: f.on(f.discard, { go: "saving" }),
    saving: { save: f.task(f.data<number>, { done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { save: async () => 1 } })
  const run = app.view.send.go!()
  const results = await run.settled
  expect(results).toEqual({ save: { status: "done", value: 1 } })
  expect(results.save).toBe(await run.tasks.save)
  app.stop()
})
