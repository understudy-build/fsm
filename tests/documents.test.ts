import { test, expect } from "vitest"

import { documents, type Write } from "../examples/documents.js"
import { virtualClock } from "../src/verify.js"

const saved = { type: "saved", id: "42" } as const
const draft = (text: string, id: string | null = null) => ({ text, visibility: "private", id })

function editor() {
  const clock = virtualClock()
  const writes: {
    request: Parameters<Write>[0]
    signal: AbortSignal
    reply: PromiseWithResolvers<Awaited<ReturnType<Write>>>
  }[] = []
  const app = documents(
    (request, { signal }) => {
      const reply = Promise.withResolvers<Awaited<ReturnType<Write>>>()
      writes.push({ request, signal, reply })
      return reply.promise
    },
    { clock },
  )
  function type(text: string) {
    app.attempt("edit", { text })
    clock.advance(2000)
  }
  async function finish(result: Awaited<ReturnType<Write>> = saved) {
    const change = Promise.withResolvers<void>()
    const leave = app.subscribe(() => change.resolve())
    writes.at(-1)!.reply.resolve(result)
    await change.promise
    leave()
  }
  return { clock, writes, app, type, finish }
}

test("A, B and C keep their order and the create response belongs only to A", async () => {
  const { app, type, writes, finish } = editor()
  type("A")
  type("B")
  type("C")
  expect(writes).toHaveLength(1)
  expect(writes[0]!.signal.aborted).toBe(false)
  await finish()
  expect(app.get().data.saved?.text).toBe("A")
  expect(writes[1]!.request).toEqual(draft("B", "42"))
  await finish()
  await finish()
  expect(writes.map((w) => w.request)).toEqual([draft("A"), draft("B", "42"), draft("C", "42")])
  expect(app.get().data.saved?.text).toBe("C")
  app.stop()
})

test("visibility belongs to the edit, while the record ID belongs to dispatch", async () => {
  const { app, clock, writes, type, finish } = editor()
  type("A")
  app.attempt("edit", { text: "B" })
  app.attempt("visibility", { value: "public" })
  clock.advance(1999)
  await finish()
  expect(writes).toHaveLength(1)
  clock.advance(1)
  expect(writes[1]!.request).toEqual(draft("B", "42"))
  await finish()
  expect(app.get().data.draft.visibility).toBe("public")
  expect(app.get().data.saved?.visibility).toBe("private")
  app.stop()
})

test("a flush cancels its original timer and chases edits until the latest draft is saved", async () => {
  const { app, clock, writes, finish } = editor()
  expect(app.attempt("flush")).toEqual({ status: "refused", reason: "empty" })
  app.attempt("edit", { text: "A" })
  app.attempt("flush")
  expect(clock.pending).toBe(0)
  expect(writes[0]!.request).toEqual(draft("A"))
  app.attempt("edit", { text: "B" })
  app.attempt("edit", { text: "C" })
  clock.advance(4000)
  expect(writes).toHaveLength(1)
  await finish()
  expect(writes[1]!.request).toEqual(draft("C", "42"))
  expect(app.get().data.sync.type).toBe("waiting")
  await finish()
  expect(app.get().data.sync.type).toBe("done")
  app.attempt("flush")
  expect(writes).toHaveLength(2)
  app.stop()
})

test("a typed failure halts the queue. Retry writes the latest draft even after a failed create", async () => {
  const { app, writes, type, finish } = editor()
  type("A")
  type("B")
  app.attempt("flush")
  const failure = { type: "failed", reason: "offline" } as const
  await finish(failure)
  expect(app.get().data.sync).toEqual(failure)
  expect(writes).toHaveLength(1)
  app.attempt("flush")
  expect(writes[1]!.request).toEqual(draft("B"))
  await finish()
  expect(app.get().data.sync.type).toBe("done")
  app.stop()
})

test("equal keystrokes restart the timer and stopping cancels both independent lifetimes", () => {
  const { app, clock, writes } = editor()
  app.attempt("edit", { text: "A" })
  clock.advance(1999)
  app.attempt("edit", { text: "A" })
  clock.advance(1999)
  expect(writes).toHaveLength(0)
  clock.advance(1)
  app.attempt("edit", { text: "B" })
  app.stop()
  expect(writes[0]!.signal.aborted).toBe(true)
  expect(clock.pending).toBe(0)
})

test("visibility-only changes during a flush get a distinct write even without another keystroke", async () => {
  const { app, writes, finish } = editor()
  app.attempt("edit", { text: "A" })
  app.attempt("flush")
  app.attempt("visibility", { value: "public" })
  await finish()
  expect(writes[1]?.request).toEqual({ ...draft("A", "42"), visibility: "public" })
  await finish()
  expect(app.get().data.sync.type).toBe("done")
  app.stop()
})

test("a lost acknowledgement blocks blind retries until the caller reconciles remote state", async () => {
  const { app, writes, type, finish } = editor()
  type("A")
  type("B")
  const ready = Promise.withResolvers<void>()
  const leave = app.subscribe(() => ready.resolve())
  writes[0]!.reply.reject(new Error("lost acknowledgement"))
  await ready.promise
  leave()
  expect(app.get().data.sync).toEqual({ type: "failed", reason: "uncertain" })
  expect(app.attempt("flush")).toEqual({ status: "refused", reason: "reconcile" })
  expect(writes).toHaveLength(1)
  const confirmed = { id: "42", saved: { text: "A", visibility: "private" as const } }
  app.attempt("reconcile", { confirmed })
  confirmed.saved.text = "changed after reconciliation"
  expect(app.get().data.saved?.text).toBe("A")
  app.attempt("flush")
  expect(writes[1]?.request).toEqual(draft("B", "42"))
  await finish()
  app.stop()
})
