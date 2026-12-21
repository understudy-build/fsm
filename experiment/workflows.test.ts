import { waitFor } from "@local/fsm/wait"
import { it, expect } from "vitest"
import * as f from "@local/fsm"
import { virtualClock } from "@local/fsm/verify"
import { loadAccount, type Permissions } from "./account.js"
import { paymentMachine } from "./payment.js"
import { autoSave } from "./drafts.js"

it.each(["profile", "permissions"])("waits for both tasks with %s first", async (first) => {
  const profile = Promise.withResolvers<{ name: string }>()
  const permissions = Promise.withResolvers<Permissions>()
  const app = loadAccount({ profile: () => profile.promise, permissions: () => permissions.promise })
  const result = app.at("idle")!.load({ user: "Eli", team: "A" })
  const updated = waitFor(app, "ready")
  const partial = Promise.withResolvers<void>()
  app.subscribe((s) => {
    if (s._tag === "loading" && s[first as "profile" | "permissions"]) partial.resolve()
  })
  const resolve = {
    profile: () => profile.resolve({ name: "Eli" }),
    permissions: () => permissions.resolve(["read"]),
  }
  resolve[first as keyof typeof resolve]()
  await partial.promise
  resolve[first === "profile" ? "permissions" : "profile"]()
  expect(await result).toEqual({ _tag: "ready", profile: { name: "Eli" }, permissions: ["read"] })
  expect(await updated).toEqual(await result)
  app.stop()
})
it("replaces a load and returns the deadline as a domain failure", async () => {
  const clock = virtualClock()
  const app = loadAccount(
    { profile: () => new Promise(() => {}), permissions: () => new Promise(() => {}) },
    { clock },
  )
  const first = app.at("idle")!.load({ user: "Eli", team: "A" })
  const second = app.at("loading")!.load({ user: "Ana", team: "B" })
  clock.advance(2000)
  expect(await first).toEqual({ _tag: "cancelled" })
  expect(await second).toEqual({ _tag: "failed", reason: "timeout" })
  app.stop()
})
it("keeps the original payment open through confirmation", async () => {
  const app = f
    .actor(paymentMachine, {
      tasks: {
        pay: async () => "challenged" as const,
        confirm: async () => ({ _tag: "redirect" as const, url: "/next" }),
      },
    })
    .start()
  const result = await app.at("idle")!.pay({ invoice: "1" })
  expect(result).toEqual({ _tag: "redirecting", invoice: "1", url: "/next" })
  expect(app.get()._tag).toBe("redirecting")
  app.stop()
})
it("distinguishes paid, rejected and cancelled and allows the next payment", async () => {
  const app = f
    .actor(paymentMachine, {
      tasks: {
        pay: async (id) => {
          if (id === "2") throw "declined"
          return "paid" as const
        },
        confirm: async () => ({ _tag: "paid" as const }),
      },
    })
    .start()
  expect(await app.at("idle")!.pay({ invoice: "1" })).toEqual({ _tag: "paid" })
  expect(await app.at("paid")!.pay({ invoice: "2" })).toEqual({ _tag: "payFailed", error: "declined" })
  const third = app.at("payFailed")!.pay({ invoice: "3" })
  app.at("paying")!.cancel()
  expect(await third).toEqual({ _tag: "idle" })
  expect(app.get()).toEqual({ _tag: "idle" })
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
  }).start()
  expect(await app.at("idle")!.flush()).toEqual({ _tag: "idle" })
  app.at("idle")!.edit({ draft: "A" })
  const saving = app.at("editing")!.flush()
  expect(writes).toEqual(["A"])
  app.at("saving")!.edit({ draft: "B" })
  const joined = app.at("saving")!.flush()
  first.resolve()
  await next.promise
  expect(writes).toEqual(["A", "B"])
  second.resolve()
  expect(await Promise.all([saving, joined])).toEqual([{ _tag: "idle" }, { _tag: "idle" }])
  app.stop()
})
it("returns the failed draft on flush", async () => {
  const app = autoSave(async () => {
    throw "offline"
  }).start()
  app.at("idle")!.edit({ draft: "A" })
  expect(await app.at("editing")!.flush()).toEqual({ _tag: "failed", draft: "A" })
  app.stop()
})
