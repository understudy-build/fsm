import * as f from "@understudy-build/fsm"
import { virtualClock } from "@understudy-build/fsm/verify"
import { waitFor } from "@understudy-build/fsm/workflow"
import { it, expect } from "vitest"

import { loadAccount, loaded, type Permissions } from "./account.js"
import { autoSave, flushed } from "./drafts.js"
import { paymentMachine, settled } from "./payment.js"

it.each(["profile", "permissions"])("waits for both tasks with %s first", async (first) => {
  const profile = Promise.withResolvers<{ name: string }>()
  const permissions = Promise.withResolvers<Permissions>()
  const app = loadAccount({
    profile: () => profile.promise,
    permissions: () => permissions.promise,
  })
  const result = waitFor(app.view.send.load!({ user: "Eli", team: "A" }), loaded)
  const updated = waitFor(app, "ready")
  const partial = Promise.withResolvers<void>()
  app.subscribe((s) => {
    if (s.state === "loading" && s.data[first as "profile" | "permissions"]) partial.resolve()
  })
  const resolve = {
    profile: () => profile.resolve({ name: "Eli" }),
    permissions: () => permissions.resolve(["read"]),
  }
  resolve[first as keyof typeof resolve]()
  await partial.promise
  resolve[first === "profile" ? "permissions" : "profile"]()
  expect(await result).toEqual({
    status: "done",
    state: "ready",
    data: { profile: { name: "Eli" }, permissions: ["read"] },
  })
  expect(await updated).toEqual(app.get())
  app.stop()
})
it("replaces a load and returns the deadline as a domain failure", async () => {
  const clock = virtualClock()
  const app = loadAccount(
    { profile: () => new Promise(() => {}), permissions: () => new Promise(() => {}) },
    { clock },
  )
  const first = waitFor(app.view.send.load!({ user: "Eli", team: "A" }), loaded)
  const second = waitFor(app.view.send.load!({ user: "Ana", team: "B" }), loaded)
  clock.advance(2000)
  expect(await first).toEqual({ status: "cancelled" })
  expect(await second).toEqual({
    status: "done",
    state: "failed",
    data: { reason: "timeout" },
  })
  app.stop()
})
it("keeps the original payment open through confirmation", async () => {
  const app = f.actor(paymentMachine, {
    tasks: {
      pay: async () => "challenged" as const,
      confirm: async () => ({ type: "redirect" as const, url: "/next" }),
    },
  })
  const result = await waitFor(app.view.send.pay!({ invoice: "1" }), settled)
  const redirecting = { state: "redirecting", data: { invoice: "1", url: "/next" } }
  expect(result).toEqual({ status: "done", ...redirecting })
  expect(app.get()).toEqual(redirecting)
  app.stop()
})
it("distinguishes paid, rejected and cancelled and allows the next payment", async () => {
  const app = f.actor(paymentMachine, {
    tasks: {
      pay: async (id) => {
        if (id === "2") throw "declined"
        return "paid" as const
      },
      confirm: async () => ({ type: "paid" as const }),
    },
  })
  expect(await waitFor(app.view.send.pay!({ invoice: "1" }), settled)).toEqual({
    status: "done",
    state: "paid",
  })
  expect(await waitFor(app.view.send.pay!({ invoice: "2" }), settled)).toEqual({
    status: "done",
    state: "payFailed",
    data: { error: "declined" },
  })
  const third = waitFor(app.view.send.pay!({ invoice: "3" }), settled)
  app.view.send.cancel!()
  expect(await third).toEqual({ status: "done", state: "idle" })
  expect(app.get()).toEqual({ state: "idle" })
  app.stop()
})
it("flush skips debounce, joins an in-flight save and waits for queued changes", async () => {
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const next = Promise.withResolvers<void>()
  const writes: string[] = []
  const app = autoSave((text) => {
    writes.push(text)
    if (text === "A") return first.promise
    next.resolve()
    return second.promise
  })
  expect(await waitFor(app.view.send.flush!(), flushed)).toEqual({ status: "done", state: "idle" })
  app.view.send.edit!({ draft: "A" })
  const saving = waitFor(app.view.send.flush!(), flushed)
  expect(writes).toEqual(["A"])
  app.view.send.edit!({ draft: "B" })
  const joined = waitFor(app.view.send.flush!(), flushed)
  first.resolve()
  await next.promise
  expect(writes).toEqual(["A", "B"])
  second.resolve()
  const done = { status: "done", state: "idle" }
  expect(await Promise.all([saving, joined])).toEqual([done, done])
  app.stop()
})
it("returns the failed draft on flush", async () => {
  const app = autoSave(async () => {
    throw "offline"
  })
  app.view.send.edit!({ draft: "A" })
  expect(await waitFor(app.view.send.flush!(), flushed)).toEqual({
    status: "done",
    state: "failed",
    data: { draft: "A" },
  })
  app.stop()
})
