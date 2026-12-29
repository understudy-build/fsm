import { HttpResponse } from "msw/http"
import { expect, it } from "vitest"

import { search, type Lookup } from "../../examples/search.js"
import { actor } from "../../src/index.js"
import { virtualClock } from "../../src/verify.js"
import { waitFor } from "../../src/workflow.js"
import { endpoint, network, origin } from "./server.js"

network()

/** Read one hit per line and report the count as lines arrive. */
const lookup: Lookup = async (query, { signal, progress }) => {
  const response = await fetch(`${origin}/hits?q=${encodeURIComponent(query)}`, { signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const hits: string[] = []
  let rest = ""
  for await (const part of response.body!.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + part).split("\n")
    rest = lines.pop()!
    if (lines.length) progress(hits.push(...lines))
  }
  return hits
}

function open() {
  const hits = endpoint("get", `${origin}/hits`)
  const clock = virtualClock()
  const recorded: string[] = []
  const app = actor(search, {
    clock,
    onOutput: ({ query }) => recorded.push(query),
    tasks: { fetch: (query, { signal, push }) => lookup(query, { signal, progress: push }) },
  })
  const find = (query: string) => app.attempt("search", { query })
  return { app, clock, find, hits, recorded }
}

function stream() {
  const { readable, writable } = new TransformStream<string, string>()
  const writer = writable.getWriter()
  return { response: new Response(readable.pipeThrough(new TextEncoderStream())), writer }
}

it("counts hits while they stream in, across chunks that split a line", async () => {
  const { app, find, hits, recorded } = open()
  find(" lake ")
  const { response, writer } = stream()
  const call = await hits.call(0)
  expect(call.url.searchParams.get("q")).toBe("lake")
  call.reply(response)
  void writer.write("Como\nGar")
  await expect.poll(app.get).toEqual({ state: "loading", data: { query: "lake", received: 1 } })
  void writer.write("da\n")
  await expect.poll(app.get).toEqual({ state: "loading", data: { query: "lake", received: 2 } })
  expect(recorded).toEqual([])
  void writer.close()
  expect(await waitFor(app, "ready")).toEqual({
    state: "ready",
    data: { query: "lake", hits: ["Como", "Garda"] },
  })
  expect(recorded).toEqual(["lake"])
  app.stop()
})

it("shows the last query when replies arrive out of order, and drops the first request", async () => {
  const { app, find, hits, recorded } = open()
  find("la")
  const first = await hits.call(0)
  find("lake")
  const second = await hits.call(1)
  await expect.poll(() => first.signal.aborted).toBe(true)
  second.reply(new HttpResponse("Como\n"))
  first.reply(new HttpResponse("Lagos\n"))
  expect(await waitFor(app, "ready")).toEqual({
    state: "ready",
    data: { query: "lake", hits: ["Como"] },
  })
  expect(recorded).toEqual(["lake"])
  app.stop()
})

it("sends nothing for a blank query or one that is already loading", async () => {
  const { app, find, hits } = open()
  expect(find("  ")).toMatchObject({ status: "refused", reason: "empty" })
  find("lake")
  expect(find("lake ")).toMatchObject({ status: "refused", reason: "pending" })
  const call = await hits.call(0)
  call.reply(new HttpResponse("Como\n"))
  await waitFor(app, "ready")
  expect(hits.calls).toHaveLength(1)
  app.stop()
})

it("gives up on a body that stalls at the deadline, and asks again on retry", async () => {
  const { app, clock, find, hits } = open()
  find("lake")
  const { response, writer } = stream()
  const stalled = await hits.call(0)
  stalled.reply(response)
  void writer.write("Como\n")
  await expect.poll(app.get).toMatchObject({ data: { received: 1 } })
  clock.advance(5_000)
  expect(app.get()).toEqual({ state: "failed", data: { query: "lake", error: "timeout" } })
  app.attempt("retry")
  expect(app.get()).toEqual({ state: "loading", data: { query: "lake", received: 0 } })
  const again = await hits.call(1)
  again.reply(new HttpResponse("Garda\n"))
  expect((await waitFor(app, "ready")).data.hits).toEqual(["Garda"])
  expect(clock.pending).toBe(0)
  app.stop()
})

it.each([
  ["the connection drops", () => HttpResponse.error()],
  ["the server fails", () => new HttpResponse(null, { status: 503 })],
])("reports a failed search when %s", async (_, response) => {
  const { app, find, hits, recorded } = open()
  find("lake")
  const call = await hits.call(0)
  call.reply(response())
  expect(await waitFor(app, "failed")).toEqual({
    state: "failed",
    data: { query: "lake", error: "offline" },
  })
  expect(recorded).toEqual([])
  app.stop()
})
