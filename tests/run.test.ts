import { expect, expectTypeOf, onTestFinished, test, vi } from "vitest"

import { child, group, parallel } from "../src/compose.js"
import * as f from "../src/index.js"
import { simulate } from "../src/verify.js"
import { waitFor } from "../src/workflow.js"

test("a plain row keeps the result, while discard leaves it available to the caller", async () => {
  const read = async () => 0
  const model = f.machine("idle", {
    idle: f.on(f.discard, { show: "reading", hide: "checking" }),
    reading: { load: f.run(read, { done: f.to("ready"), fail: "idle" }) },
    checking: { check: f.run(read, { done: "idle", fail: "idle" }) },
    ready: {},
  })
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  expect(await app.view.send.hide!().tasks.check).toEqual({ status: "done", value: 0 })
  expect(app.get()).toEqual({ state: "idle" })
  await app.view.send.show!().settled
  expect(app.get()).toEqual({ state: "ready", data: 0 })
  expectTypeOf(model.next.show().next["load.done"](0).data).toEqualTypeOf<number>()
})

test("services reaching one row contribute a union, and other entries must satisfy it", async () => {
  const model = f.machine("idle", {
    idle: { nearby: "local", online: "remote", restore: "ready" },
    local: { read: f.run(async () => ({ city: "Lyon" }), { done: "ready", fail: "idle" }) },
    remote: { fetch: f.run(async () => ({ place: "Opera" }), { done: "ready", fail: "idle" }) },
    ready: { back: "idle" },
  })
  type Place = { city: string } | { place: string }
  expectTypeOf<f.DataOf<typeof model, "ready">>().toEqualTypeOf<Place>()
  expectTypeOf<f.InputOf<typeof model, "ready">>().toEqualTypeOf<Place>()
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  await app.view.send.nearby!().settled
  expect(app.get()).toEqual({ state: "ready", data: { city: "Lyon" } })
  app.view.send.back!()
  await app.view.send.online!().settled
  expect(app.get()).toEqual({ state: "ready", data: { place: "Opera" } })
  expect(model.next.restore({ place: "Museum" }).data).toEqual({ place: "Museum" })
  // @ts-expect-error a second way into ready cannot add a third shape
  model.next.restore({ id: 2 })
})

test("the service parameter types the event and the state that owns the request", async () => {
  const lookup = async (city: string) => ({ place: city.toUpperCase() })
  const model = f.machine("idle", {
    idle: { search: "loading" },
    loading: { lookup: f.run(lookup, { done: "ready", fail: "idle" }) },
    ready: {},
  })
  const loading = model.next.search("Paris")
  expectTypeOf(loading.data).toEqualTypeOf<string>()
  expect(loading.data).toBe("Paris")
  expectTypeOf<f.DataOf<typeof model, "ready">>().toEqualTypeOf<{ place: string }>()
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  await app.view.send.search!("Lyon").settled
  expect(app.get()).toEqual({ state: "ready", data: { place: "LYON" } })
})

function search(lookup: f.Task<string, string>) {
  return f.machine("idle", {
    idle: { search: "loading" },
    loading: {
      lookup: f.run(lookup, { input: "city", done: "ready", fail: "idle" }),
      search: f.to("loading"),
      cancel: "idle",
    },
    ready: {},
  })
}

test("parallel services receive their own fields from the same event", () => {
  const model = f.machine("idle", {
    idle: { load: "loading" },
    loading: {
      profile: f.run(async (user: string) => user.toUpperCase(), {
        input: "user",
        done: "ready",
        fail: "idle",
      }),
      permissions: f.run(async (team: number) => team.toFixed(), {
        input: "team",
        done: "ready",
        fail: "idle",
      }),
    },
    ready: {},
  })
  const run = simulate(model)
  run.send("load", { user: "Ada", team: 17 })
  expect(run.job("profile").input).toBe("Ada")
  expect(run.job("permissions").input).toBe(17)
  run.job("permissions").resolve("read")
  expect(run.get()).toEqual({ state: "ready", data: "read" })
})

test("a later service selects its field without narrowing the previous result", async () => {
  const find = async (email: string) => ({ id: 42, email })
  const load = async (id: number) => ({ name: `User ${id}` })
  const directory = f.machine("idle", {
    idle: { open: "finding" },
    finding: { find: f.run(find, { done: "loading", fail: "idle" }) },
    loading: { load: f.run(load, { input: "id", done: "ready", fail: "idle" }) },
    ready: {},
  })
  expectTypeOf<f.DataOf<typeof directory, "loading">>().toEqualTypeOf<{
    id: number
    email: string
  }>()
  const app = f.actor(directory)
  onTestFinished(() => app.stop())
  app.view.send.open!("ada@example.org")
  expect(await waitFor(app, "ready")).toEqual({ state: "ready", data: { name: "User 42" } })
})

test("a shared service gets its input from each plain state in the group", async () => {
  const lookup = async (city: string) => city.toUpperCase()
  const model = f.machine("idle", {
    idle: { open: "map", list: "list" },
    places: group(
      { map: {}, list: {} },
      {
        lookup: f.run(lookup, { input: "city", done: "ready", fail: "idle" }),
      },
    ),
    ready: {},
  })
  expect(model.next.open({ city: "Lyon" }).data.city).toBe("Lyon")
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  await app.view.send.list!({ city: "Paris" }).settled
  expect(app.get()).toEqual({ state: "ready", data: "PARIS" })
})

test("a service runs only in live sessions and each actor can replace it independently", async () => {
  const calls: string[] = []
  const model = search(async (city) => {
    calls.push(city)
    return city.toUpperCase()
  })
  const pure = model.next.search({ city: "Paris" }).next["lookup.done"]("Water")
  expect(pure.data).toBe("Water")
  const preview = simulate(model)
  preview.send("search", { city: "Vienna" })
  preview.job("lookup").resolve("Opera")
  expect(simulate(model, preview.trace).get()).toEqual({ state: "ready", data: "Opera" })
  expect(calls).toEqual([])

  const regular = f.actor(model)
  const local = f.actor(model, { tasks: { lookup: async (city) => city.toLowerCase() } })
  onTestFinished(() => {
    regular.stop()
    local.stop()
  })
  const original = regular.view.send.search!({ city: "Lyon" })
  const changed = local.view.send.search!({ city: "Tokyo" })
  expect(await original.tasks.lookup).toEqual({ status: "done", value: "LYON" })
  expect(regular.get()).toEqual({ state: "ready", data: "LYON" })
  expect(await changed.tasks.lookup).toEqual({ status: "done", value: "tokyo" })
  expect(local.get()).toEqual({ state: "ready", data: "tokyo" })
  expect(calls).toEqual(["Lyon"])
})

test("an override left undefined keeps the service the table supplies", async () => {
  const model = search(async (city) => city.toUpperCase())
  const custom: { lookup?: (city: string) => Promise<string> } = {}
  const regular = f.actor(model, { tasks: { lookup: custom.lookup } })
  const parent = f.actor(f.machine("active", { active: { box: child(model) } }), {
    children: { box: { tasks: { lookup: custom.lookup } } },
  })
  onTestFinished(() => {
    regular.stop()
    parent.stop()
  })
  const lyon = { status: "done", value: "LYON" }
  expect(await regular.view.send.search!({ city: "Lyon" }).tasks.lookup).toEqual(lyon)
  const box = parent.children.box!
  expect(await box.view.send.search!({ city: "Lyon" }).tasks.lookup).toEqual(lyon)
})

test("a task route left undefined counts as absent", async () => {
  const match = { yes: "ready", no: "idle" } as const
  const spec = { done: undefined, match, fail: "idle" }
  const model = f.machine("asking", {
    asking: {
      ask: f.run(
        async (): Promise<"yes" | "no"> => "yes",
        spec as unknown as { match: typeof match; fail: "idle" },
      ),
    },
    ready: {},
    idle: {},
  })
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  await vi.waitFor(() => expect(app.get()).toEqual({ state: "ready" }))
  const wrong = "Task needs fail and exactly one of done or match"
  for (const bad of [
    { done: undefined, match: undefined, fail: "idle" },
    { done: "ready", fail: undefined },
  ])
    expect(() => f.run(async () => "yes", bad as never)).toThrow(wrong)
})

test("re-entry cancels the previous invocation and ignores a late result", async () => {
  const first = Promise.withResolvers<string>()
  const signals: AbortSignal[] = []
  const app = f.actor(
    search(async (city, { signal }) => {
      signals.push(signal)
      return city === "Paris" ? first.promise : "Fourvière"
    }),
  )
  onTestFinished(() => app.stop())
  const paris = app.view.send.search!({ city: "Paris" })
  const lyon = app.view.send.search!({ city: "Lyon" })
  expect(app.get()).toEqual({ state: "loading", data: { city: "Lyon" } })
  expect(signals[0]?.aborted).toBe(true)
  first.resolve("Tour Eiffel")
  expect(await paris.tasks.lookup).toEqual({ status: "cancelled" })
  expect(await lyon.tasks.lookup).toEqual({ status: "done", value: "Fourvière" })
  expect(app.get()).toEqual({ state: "ready", data: "Fourvière" })
})

test("children and regions inherit the implementation and bind overrides by name", async () => {
  const model = search(async (city) => city.toUpperCase())
  const family = f.machine("active", { active: { box: child(model) } })
  const parent = f.actor(family)
  const screen = f.actor(f.machine("active", { active: parallel({ box: model }) }), {
    children: { box: { tasks: { lookup: async (city) => city.toLowerCase() } } },
  })
  onTestFinished(() => {
    parent.stop()
    screen.stop()
  })
  await parent.children.box!.view.send.search!({ city: "Lyon" }).tasks.lookup
  await screen.children.box!.view.send.search!({ city: "Lyon" }).tasks.lookup
  expect(parent.children.box!.get()).toEqual({ state: "ready", data: "LYON" })
  expect(screen.children.box!.get()).toEqual({ state: "ready", data: "lyon" })
})

test("inline services infer the state input, the result, and the failure route", async () => {
  const model = f.machine("idle", {
    idle: { submit: "saving" },
    saving: f.on(f.data<{ value: number }>, {
      save: f.run(
        async ({ value }, { signal }) => {
          expectTypeOf(value).toEqualTypeOf<number>()
          signal.throwIfAborted()
          if (value < 0) throw new RangeError("Negative quantity")
          return value * 2
        },
        {
          done: { to: "ready", map: ({ value }, total) => ({ value, total }) },
          fail: f.to("failed", (_, cause) => String(cause)),
        },
      ),
    }),
    ready: {},
    failed: { retry: "saving" },
  })
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  expect(await app.view.send.submit!({ value: -1 }).tasks.save).toMatchObject({ status: "failed" })
  expect(app.get()).toEqual({ state: "failed", data: "RangeError: Negative quantity" })
  const result = await app.view.send.retry!({ value: 3 }).tasks.save
  if (result.status !== "done") throw new Error(result.status)
  expectTypeOf(result.value).toEqualTypeOf<number>()
  expect(result.value).toBe(6)
  expectTypeOf<f.DataOf<typeof model, "ready">>().toEqualTypeOf<{
    readonly value: number
    readonly total: number
  }>()
  expect(app.get()).toEqual({ state: "ready", data: { value: 3, total: 6 } })
})

test("a null override is a mistake, not the default", () => {
  const model = f.machine("a", {
    a: { read: f.run(async () => {}, { done: "b", fail: "b" }) },
    b: {},
  })
  expect(() => f.actor(model, { tasks: { read: null as never } })).toThrow(
    'Missing task for "read"',
  )
})
