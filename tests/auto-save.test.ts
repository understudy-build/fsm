import { expect, it, vi } from "vitest"

import { autoSave } from "../examples/auto-save.js"
import { virtualClock } from "../src/virtualClock.js"
import { waitFor } from "../src/workflow.js"

function editor() {
  const clock = virtualClock()
  const writes: { draft: string; signal: AbortSignal; result: PromiseWithResolvers<void> }[] = []
  const app = autoSave(
    (draft, signal) => {
      const result = Promise.withResolvers<void>()
      writes.push({ draft, signal, result })
      return result.promise
    },
    { clock, run: "observed" },
  )
  const leave = app.subscribe(() => {})
  app.attempt("edit", { draft: "A" })
  return { app, clock, writes, leave }
}

it("resets the debounce for equal text, coalesces edits and saves identical drafts twice", async () => {
  const { app, clock, writes } = editor()
  clock.advance(1499)
  app.attempt("edit", { draft: "A" })
  clock.advance(1499)
  expect(writes).toHaveLength(0)
  expect(clock.pending).toBe(1)
  clock.advance(1)
  app.attempt("edit", { draft: "B" })
  app.attempt("edit", { draft: "A" })
  expect(writes.map((w) => w.draft)).toEqual(["A"])
  expect(writes[0]!.signal.aborted).toBe(false)
  const next = new Promise<void>((resolve) => {
    app.subscribe((s) => {
      if (s.state === "saving" && s.data.queued === undefined) resolve()
    })
  })
  writes[0]!.result.resolve()
  await next
  expect(writes.map((w) => w.draft)).toEqual(["A", "A"])
  writes[1]!.result.resolve()
  expect(await waitFor(app, "saved")).toEqual({ state: "saved", data: { draft: "A" } })
  app.stop()
})

it("finishes A after unmount, waits to start B and never repeats A", async () => {
  const { app, clock, writes, leave } = editor()
  clock.advance(1500)
  app.attempt("edit", { draft: "B" })
  leave()
  expect(writes[0]!.signal.aborted).toBe(false)
  const resume = app.subscribe(() => {})
  expect(writes).toHaveLength(1)
  resume()
  writes[0]!.result.resolve()
  await vi.waitFor(() => expect(app.get()).toEqual({ state: "saving", data: { current: "B" } }))
  expect(writes).toHaveLength(1)
  app.subscribe(() => {})
  expect(writes.map((w) => w.draft)).toEqual(["A", "B"])
  writes[1]!.result.resolve()
  await waitFor(app, "saved")
  app.stop()
})

it("keeps the most recent draft, including empty text, after a detached write fails", async () => {
  const { app, clock, writes, leave } = editor()
  clock.advance(1500)
  app.attempt("edit", { draft: "" })
  leave()
  writes[0]!.result.reject(new Error("offline"))
  expect(await waitFor(app, "failed")).toEqual({ state: "failed", data: { draft: "" } })
  app.subscribe(() => {})
  app.view.send.retry!()
  expect(writes[1]?.draft).toBe("")
  writes[1]!.result.resolve()
  await waitFor(app, "saved")
  app.stop()
})

it("aborts a detached write on explicit stop and discards its reply", async () => {
  const { app, clock, writes, leave } = editor()
  clock.advance(1500)
  leave()
  app.stop()
  expect(writes[0]!.signal.aborted).toBe(true)
  const last = app.get()
  writes[0]!.result.resolve()
  await writes[0]!.result.promise
  expect(app.get()).toBe(last)
  expect(app.attempt("edit", { draft: "late" })).toEqual({ status: "stale" })
})

it("releases the debounce on last unsubscribe and starts a fresh deadline on resume", () => {
  const { app, clock, writes, leave } = editor()
  clock.advance(1499)
  leave()
  expect(clock.pending).toBe(0)
  clock.advance(1500)
  app.subscribe(() => {})
  clock.advance(1499)
  expect(writes).toHaveLength(0)
  clock.advance(1)
  expect(writes[0]?.draft).toBe("A")
  app.stop()
})
