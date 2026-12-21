import { waitFor } from "@local/fsm/wait"
import { it, expect } from "vitest"
import * as f from "@local/fsm"
import { parallel, guarded } from "./evolution.js"

it("an added audit task preserves await and records its cancellation on exit", async () => {
  const lookup = Promise.withResolvers<void>()
  const app = f
    .actor(parallel, { tasks: { lookup: () => lookup.promise, audit: () => new Promise(() => {}) } })
    .start()
  const result = app.at("idle")!.search()
  expect(app.get()._tag).toBe("loading")
  lookup.resolve()
  expect(await result).toEqual({
    lookup: { _tag: "done", value: undefined },
    audit: { _tag: "cancelled" },
  })
  expect(app.get()._tag).toBe("ready")
  app.stop()
})
it("rejects an empty workflow completion list", () => {
  expect(() =>
    f.machine("idle", {
      // @ts-expect-error missing completion states
      idle: { go: f.request("busy", { until: [] }) },
      busy: { a: f.task({ done: "ok", fail: "ok" }), b: f.task({ done: "ok", fail: "ok" }) },
      ok: {},
    }),
  ).toThrow(/completion states/)
})
it("a named request follows lookup across the audit completion", async () => {
  const pending = Promise.withResolvers<void>()
  const app = f
    .actor(parallel, { tasks: { lookup: () => pending.promise, audit: async () => {} } })
    .start()
  const result = app.at("idle")!.search().lookup
  pending.resolve()
  expect(await result).toEqual({ _tag: "done", value: undefined })
  expect(app.get()._tag).toBe("ready")
  app.stop()
})
it("refusals settle immediately and a changed key cancels the exact task", async () => {
  const app = f.actor(guarded, { tasks: { lookup: () => new Promise(() => {}) } }).start()
  expect(await app.at("idle")!.search({ city: "" })).toEqual({
    lookup: { _tag: "refused", reason: "empty" },
  })
  const result = app.at("idle")!.search({ city: "Paris" })
  app.at("busy")!.change({ city: "Lyon" })
  expect(await result).toEqual({ lookup: { _tag: "cancelled" } })
  app.stop()
})

it("reports refusal before considering whether the actor is active", async () => {
  const app = f.actor(guarded, { tasks: { lookup: () => new Promise(() => {}) } })
  expect(await app.at("idle")!.search({ city: "" })).toEqual({
    lookup: { _tag: "refused", reason: "empty" },
  })
  expect(await app.at("idle")!.search({ city: "Paris" })).toEqual({
    lookup: { _tag: "stopped" },
  })
  app.stop()
})

it("a passive waiter can see a later visit after the original request is cancelled", async () => {
  const later = Promise.withResolvers<void>()
  const app = f
    .actor(guarded, {
      tasks: { lookup: (city) => (city === "Paris" ? new Promise(() => {}) : later.promise) },
    })
    .start()
  const ready = waitFor(app, "ready")
  const original = app.at("idle")!.search({ city: "Paris" })
  app.at("busy")!.change({ city: "London" })
  expect(await original).toEqual({ lookup: { _tag: "cancelled" } })
  later.resolve()
  expect((await ready)._tag).toBe("ready")
  app.stop()
})

it("settles the service even when its result mapper throws", async () => {
  const problem = new Error("invalid result")
  const model = f.machine("idle", {
    idle: { load: "busy" },
    busy: {
      read: f.task<string>()({
        done: f.to("idle", () => {
          throw problem
        }),
        fail: "idle",
      }),
    },
  })
  const errors: unknown[] = []
  const app = f
    .actor(model, { tasks: { read: async () => "ok" }, onError: (error) => errors.push(error) })
    .start()
  expect(await app.at("idle")!.load()).toEqual({ read: { _tag: "done", value: "ok" } })
  expect(errors).toEqual([problem])
  expect(app.get()._tag).toBe("busy")
  app.stop()
})
