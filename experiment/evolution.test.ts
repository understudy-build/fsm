import { waitFor } from "@local/fsm/wait"
import { it, expect } from "vitest"
import * as f from "@local/fsm"
import { parallel, guarded } from "./evolution.js"

it("an added audit task preserves await and records its cancellation on exit", async () => {
  const lookup = Promise.withResolvers<void>()
  const app = f.actor(parallel, {
    tasks: { lookup: () => lookup.promise, audit: () => new Promise(() => {}) },
  })
  const result = app.view.send.search!()
  expect(app.get().state).toBe("loading")
  lookup.resolve()
  expect(await result.settled).toEqual({
    lookup: { status: "done", value: undefined },
    audit: { status: "cancelled" },
  })
  expect(app.get().state).toBe("ready")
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
  const app = f.actor(parallel, { tasks: { lookup: () => pending.promise, audit: async () => {} } })
  const result = app.view.send.search!().tasks.lookup
  pending.resolve()
  expect(await result).toEqual({ status: "done", value: undefined })
  expect(app.get().state).toBe("ready")
  app.stop()
})
it("refusals settle immediately and a changed key cancels the exact task", async () => {
  const app = f.actor(guarded, { tasks: { lookup: () => new Promise(() => {}) } })
  expect(await app.view.send.search!({ city: "" }).settled).toEqual({
    lookup: { status: "refused", reason: "empty" },
  })
  const result = app.view.send.search!({ city: "Paris" })
  app.view.send.change!({ city: "Lyon" })
  expect(await result.settled).toEqual({ lookup: { status: "cancelled" } })
  app.stop()
})

it("reports a refusal at once, and other outcomes when an unobserved actor stops", async () => {
  const app = f.actor(guarded, { run: "observed", tasks: { lookup: () => new Promise(() => {}) } })
  expect(await app.view.send.search!({ city: "" }).settled).toEqual({
    lookup: { status: "refused", reason: "empty" },
  })
  const { settled } = app.view.send.search!({ city: "Paris" })
  app.stop()
  expect(await settled).toEqual({ lookup: { status: "stopped" } })
})

it("a passive waiter can see a later visit after the original request is cancelled", async () => {
  const later = Promise.withResolvers<void>()
  const app = f.actor(guarded, {
    tasks: { lookup: (city) => (city === "Paris" ? new Promise(() => {}) : later.promise) },
  })
  const ready = waitFor(app, "ready")
  const original = app.view.send.search!({ city: "Paris" })
  app.view.send.change!({ city: "London" })
  expect(await original.settled).toEqual({ lookup: { status: "cancelled" } })
  later.resolve()
  expect((await ready).state).toBe("ready")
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
  const app = f.actor(model, {
    tasks: { read: async () => "ok" },
    onError: (error) => errors.push(error),
  })
  expect(await app.view.send.load!().settled).toEqual({ read: { status: "done", value: "ok" } })
  expect(errors).toEqual([problem])
  expect(app.get().state).toBe("busy")
  app.stop()
})
