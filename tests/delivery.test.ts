import { expect, it } from "vitest"

import { parallel } from "../src/compose.js"
import * as f from "../src/index.js"
import { waitFor } from "../src/workflow.js"

it("keeps the last committed visit when the error handler stops a failed task", async () => {
  const request = f.machine("idle", {
    idle: { start: "loading" },
    loading: { read: f.task({ done: "ready", fail: "failed" }) },
    ready: {},
    failed: {},
  })
  const error = Error("offline")
  const app = f.actor(request, {
    tasks: { read: () => Promise.reject(error) },
    onError: () => app.stop(),
  })
  const step = app.view.send.start!()
  const finish = waitFor(step, ["ready", "failed"])
  expect(await step.tasks.read).toEqual({ status: "failed", error })
  expect(await finish).toEqual({ status: "stopped" })
  expect(app.get()).toEqual({ state: "loading" })
})

it("discards a decision if its caller closed the actor before commit", async () => {
  const model = f.machine("open", {
    open: { close: f.to("closed", () => stop()) },
    closed: {},
  })
  const app = f.actor(model)
  function stop(): void {
    app.stop()
  }
  const step = app.view.send.close!()
  expect(step.status).toBe("stale")
  expect(await waitFor(step, "closed")).toEqual({ status: "stale" })
  expect(app.get()).toEqual({ state: "open" })
})

const notice = f.machine("hidden", {
  hidden: { show: "shown" },
  shown: { show: f.to("shown"), hide: "hidden" },
})

it("keeps an active wait after its record expires and cancels it on a later claim", async () => {
  const app = f.actor(notice, { maxSteps: 1 })
  const first = waitFor(app.view.send.show!(), "hidden")
  const second = waitFor(app.view.send.show!(), "hidden")
  const last = waitFor(app.view.send.show!(), "hidden")
  app.view.send.hide!()
  expect(await Promise.all([first, second, last])).toEqual([
    { status: "cancelled" },
    { status: "cancelled" },
    { status: "done", state: "hidden" },
  ])
  app.stop()
})

it("assigns queued region sends their place on delivery, preserving transient states", async () => {
  const model = f.machine("open", { open: parallel({ notice }) })
  const app = f.actor(model)
  const region = app.children.notice!
  const waits: Promise<unknown>[] = []
  region.subscribe(({ state }) => {
    if (state !== "shown") return
    const hide = region.view.send.hide!()
    const show = region.view.send.show!()
    waits.push(waitFor(show, "shown"), waitFor(hide, "hidden"))
  })
  const shown = region.view.send.show!()
  expect(region.get()).toEqual({ state: "hidden" })
  expect(await Promise.all([waitFor(shown, "shown"), ...waits])).toEqual([
    { status: "done", state: "shown" },
    { status: "stale" },
    { status: "done", state: "hidden" },
  ])
  expect(() => waitFor(shown, "hidden")).toThrow("Call waitFor right after its send")
  app.stop()
})

it("never expires a region's own send before it returns", async () => {
  const model = f.machine("open", { open: parallel({ notice }) })
  const app = f.actor(model, { maxSteps: 2 })
  const region = app.children.notice!
  const first = region.view.send.show!()
  region.subscribe(({ state }) => {
    if (state === "shown") region.view.send.hide!()
  })
  const shown = region.view.send.show!()
  const hidden = waitFor(shown, "hidden")
  region.view.send.show!()
  expect(() => waitFor(first, "hidden")).toThrow("Call waitFor right after its send")
  expect(await hidden).toEqual({ status: "done", state: "hidden" })
  app.stop()
})

it("releases a reservation if its own guard stopped the actor", async () => {
  const request = f.machine("idle", {
    idle: { start: "loading" },
    loading: {
      read: f.task({
        when: () => {
          stop()
          return true
        },
        done: "ready",
        fail: "idle",
      }),
    },
    ready: {},
  })
  const app = f.actor(request, { tasks: { read: async () => {} } })
  function stop(): void {
    app.stop()
  }
  const step = app.view.send.start!()
  expect(step.status).toBe("stale")
  expect(await step.tasks.read).toEqual({ status: "stopped" })
  expect(app.get()).toEqual({ state: "idle" })
})
