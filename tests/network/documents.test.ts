import { http, HttpResponse } from "msw/http"
import { expect, it } from "vitest"

import { documents, type Write } from "../../examples/documents.js"
import { virtualClock } from "../../src/verify.js"
import { network, origin, server } from "./server.js"

network()

type Body = { text: string; visibility: "private" | "public" }

/** A document store on the wire. `next` decides what happens to the reply of the next write. */
function store() {
  const saved = new Map<string, Body>()
  const log: string[] = []
  let next: "reply" | "lose reply" | "conflict" = "reply"
  async function write(request: Request, id: string) {
    log.push(`${request.method} ${id}`)
    const outcome = next
    next = "reply"
    if (outcome === "conflict") return new HttpResponse(null, { status: 409 })
    saved.set(id, (await request.json()) as Body)
    return outcome === "reply" ? HttpResponse.json({ id }) : HttpResponse.error()
  }
  server.use(
    http.post(`${origin}/documents`, ({ request }) => write(request, `doc-${saved.size + 1}`)),
    http.put(`${origin}/documents/:id`, ({ request, params }) => write(request, String(params.id))),
    http.get(`${origin}/documents`, () =>
      HttpResponse.json([...saved].map(([id, body]) => ({ id, ...body }))),
    ),
  )
  return { log, saved, will: (outcome: typeof next) => (next = outcome) }
}

const write: Write = async ({ id, ...body }, { signal }) => {
  const response = await fetch(`${origin}/documents${id ? `/${id}` : ""}`, {
    method: id ? "PUT" : "POST",
    body: JSON.stringify(body),
    signal,
  })
  if (response.status === 409) return { type: "failed", reason: "conflict" }
  const saved = (await response.json()) as { id: string }
  return { type: "saved", id: saved.id }
}

function open() {
  const clock = virtualClock()
  const app = documents(write, { clock })
  const type = (text: string) => {
    const step = app.attempt("edit", { text })
    clock.advance(2_000)
    return step
  }
  const sync = () => app.get().data.sync
  return { app, sync, type }
}

it("creates a document once and sends every later edit to the ID it received", async () => {
  const { log, saved } = store()
  const { app, type } = open()
  type("A")
  type("B")
  type("C")
  await expect.poll(() => app.get().data.saved?.text).toBe("C")
  expect(log).toEqual(["POST doc-1", "PUT doc-1", "PUT doc-1"])
  expect([...saved]).toEqual([["doc-1", { text: "C", visibility: "private" }]])
  app.stop()
})

it("asks the server after a lost reply, so that one document never becomes two", async () => {
  const { log, saved, will } = store()
  const { app, sync, type } = open()
  will("lose reply")
  type("A")
  await expect.poll(sync).toEqual({ type: "failed", reason: "uncertain" })
  // The server has the document and the client does not know it.
  expect(saved.size).toBe(1)
  expect(app.get().data.id).toBeNull()
  expect(type("B")).toMatchObject({ status: "refused", reason: "reconcile" })

  const [found] = (await (await fetch(`${origin}/documents`)).json()) as (Body & { id: string })[]
  const { id, ...body } = found!
  app.attempt("reconcile", { confirmed: { id, saved: body } })
  type("B")
  await expect.poll(() => app.get().data.saved?.text).toBe("B")
  expect(log).toEqual(["POST doc-1", "PUT doc-1"])
  expect(saved.size).toBe(1)
  app.stop()
})

it("keeps the draft after a conflict and saves the next edit", async () => {
  const { log, saved, will } = store()
  const { app, sync, type } = open()
  will("conflict")
  type("A")
  await expect.poll(sync).toEqual({ type: "failed", reason: "conflict" })
  expect(app.get().data.draft.text).toBe("A")
  expect(saved.size).toBe(0)
  type("B")
  await expect.poll(() => app.get().data.saved?.text).toBe("B")
  expect(log).toEqual(["POST doc-1", "POST doc-1"])
  app.stop()
})
