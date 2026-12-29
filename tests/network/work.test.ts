import { HttpResponse } from "msw/http"
import { expect, it } from "vitest"

import { drafts } from "../../examples/auto-save.js"
import { batch, resource, ReleaseFailed } from "../../src/activities.js"
import * as f from "../../src/index.js"
import { snapshot } from "../../src/persist.js"
import { virtualClock } from "../../src/verify.js"
import { waitFor } from "../../src/workflow.js"
import { endpoint, network, origin } from "./server.js"

network()

async function request(path: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(origin + path, init)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.status === 204 ? undefined : response.json()
}

const booking = f.machine("browsing", {
  browsing: { book: "holding" },
  holding: f.on(f.data<{ room: string; receipt?: string }>, {
    leave: "browsing",
    hold: resource<string>()({
      input: "room",
      done: f.stay(({ room }, receipt) => ({ room, receipt })),
      fail: "browsing",
    }),
  }),
})

function book() {
  const holds = endpoint("post", `${origin}/holds`)
  const releases = endpoint("delete", `${origin}/holds/:id`)
  const errors: unknown[] = []
  const app = f.actor(booking, {
    onError: (error) => errors.push(error),
    tasks: {
      // The request ignores its signal, because the server may already hold the room.
      hold: (room) => request("/holds", { method: "POST", body: room }) as Promise<string>,
      "hold.release": async (id) => void (await request(`/holds/${id}`, { method: "DELETE" })),
    },
  })
  app.attempt("book", { room: "A" })
  return { app, errors, holds, releases }
}

it("releases a room whose hold arrives after the user left", async () => {
  const { app, errors, holds, releases } = book()
  const hold = await holds.call(0)
  app.attempt("leave")
  expect(releases.calls).toEqual([])
  hold.reply(HttpResponse.json("h1"))
  const release = await releases.call(0)
  expect(release.url.pathname).toBe("/holds/h1")
  release.reply(new HttpResponse(null, { status: 204 }))
  expect(app.get()).toEqual({ state: "browsing" })
  expect(errors).toEqual([])
  app.stop()
})

it("releases the room when the actor stops, and can send a failed release again", async () => {
  const { app, errors, holds, releases } = book()
  const hold = await holds.call(0)
  hold.reply(HttpResponse.json("h1"))
  await expect.poll(app.get).toMatchObject({ data: { receipt: "h1" } })
  app.stop()
  const failed = await releases.call(0)
  // Stopping the actor must not cancel the cleanup that it starts.
  expect(failed.signal.aborted).toBe(false)
  failed.reply(new HttpResponse(null, { status: 503 }))
  await expect.poll(() => errors).toHaveLength(1)
  const [error] = errors
  if (!(error instanceof ReleaseFailed)) throw error
  expect(error).toMatchObject({ receipt: "h1", resource: "hold", cause: new Error("HTTP 503") })
  error.retry()
  const release = await releases.call(1)
  expect(release.url.pathname).toBe("/holds/h1")
  release.reply(new HttpResponse(null, { status: 204 }))
})

const album = f.machine(
  { state: "uploading", data: { files: ["a", "b", "c"] } },
  {
    uploading: f.on(f.data<{ files: readonly string[] }>, {
      upload: batch<number>()("files", {
        done: f.to("uploaded", (_, items) => items.map(({ id, value }) => `${id}:${value}`)),
        fail: f.to("failed", ({ files }, { id }) => ({ files, id })),
      }),
    }),
    uploaded: f.data<string[]>,
    failed: f.on(f.data<{ files: readonly string[]; id: string }>, {
      retry: f.to("uploading", ({ files }) => ({ files })),
    }),
  },
)

it("aborts the other uploads when one fails, and lists a retry in the order of the files", async () => {
  const uploads = endpoint("put", `${origin}/files/:name`)
  const app = f.actor(album, {
    tasks: {
      upload: (name, { signal }) =>
        request(`/files/${name}`, { method: "PUT", signal }) as Promise<number>,
    },
  })
  await uploads.call(2)
  const named = (name: string) =>
    uploads.calls.findLast(({ url }) => url.pathname === `/files/${name}`)!
  named("a").reply(HttpResponse.json(10))
  named("b").reply(new HttpResponse(null, { status: 500 }))
  expect((await waitFor(app, "failed")).data.id).toBe("b")
  await expect.poll(() => named("c").signal.aborted).toBe(true)

  app.attempt("retry")
  await uploads.call(5)
  named("c").reply(HttpResponse.json(3))
  named("b").reply(HttpResponse.json(2))
  named("a").reply(HttpResponse.json(1))
  expect((await waitFor(app, "uploaded")).data).toEqual(["a:1", "b:2", "c:3"])
  app.stop()
})

const report = f.machine("starting", {
  starting: { start: f.task(f.data<string>, { done: "waiting", fail: "failed" }) },
  waiting: f.on(f.data<string>, {
    poll: f.after(
      1_000,
      f.to("checking", (id) => id),
    ),
  }),
  checking: f.on(f.data<string>, {
    check: f.task(f.data<{ status: "running" } | { status: "ready"; url: string }>, {
      by: "status",
      match: {
        running: f.to("waiting", (id) => id),
        ready: f.to("ready", (_, { url }) => url),
      },
      fail: "failed",
    }),
    slow: f.after(10_000, "failed"),
  }),
  ready: f.data<string>,
  failed: {},
})

function poll() {
  const clock = virtualClock()
  const jobs = endpoint("post", `${origin}/reports`)
  const checks = endpoint("get", `${origin}/reports/:id`)
  const app = f.actor(report, {
    clock,
    tasks: {
      start: (_, { signal }) => request("/reports", { method: "POST", signal }) as Promise<string>,
      check: (id, { signal }) =>
        request(`/reports/${id}`, { signal }) as Promise<
          { status: "running" } | { status: "ready"; url: string }
        >,
    },
  })
  return { app, checks, clock, jobs }
}

it("polls once per second until the report is ready, and never overlaps two checks", async () => {
  const { app, checks, clock, jobs } = poll()
  const job = await jobs.call(0)
  job.reply(HttpResponse.json("r1"))
  await waitFor(app, "waiting")
  clock.advance(999)
  expect(checks.calls).toEqual([])
  clock.advance(1)
  const first = await checks.call(0)
  // A slow check holds back the next one.
  clock.advance(5_000)
  expect(checks.calls).toHaveLength(1)
  first.reply(HttpResponse.json({ status: "running" }))
  await waitFor(app, "waiting")
  clock.advance(1_000)
  const second = await checks.call(1)
  second.reply(HttpResponse.json({ status: "ready", url: "/r1.pdf" }))
  expect(await waitFor(app, "ready")).toEqual({ state: "ready", data: "/r1.pdf" })
  expect(clock.pending).toBe(0)
  app.stop()
})

it("stops polling when a check hangs, and aborts it", async () => {
  const { app, checks, clock, jobs } = poll()
  const job = await jobs.call(0)
  job.reply(HttpResponse.json("r1"))
  await waitFor(app, "waiting")
  clock.advance(1_000)
  const check = await checks.call(0)
  clock.advance(10_000)
  expect(app.get()).toEqual({ state: "failed" })
  await expect.poll(() => check.signal.aborted).toBe(true)
  app.stop()
})

it("sends an interrupted save and its queued edit again after a reload", async () => {
  const saves = endpoint("put", `${origin}/draft`)
  const codec = snapshot(drafts)
  const open = (initial?: f.StateOf<typeof drafts>) => {
    const clock = virtualClock()
    const app = f.actor(drafts, {
      clock,
      ...(initial && { initial }),
      tasks: {
        save: async (body, { signal }) =>
          void (await request("/draft", { method: "PUT", body, signal })),
      },
    })
    return { app, clock }
  }
  const before = open()
  before.app.attempt("edit", { draft: "A" })
  before.clock.advance(1_500)
  const cut = await saves.call(0)
  before.app.attempt("edit", { draft: "B" })
  const stored = codec.save(before.app.get())
  before.app.stop()
  await expect.poll(() => cut.signal.aborted).toBe(true)

  if (stored.status !== "ok") throw new Error(stored.status)
  const restored = codec.restore(stored.value)
  if (restored.status !== "ok") throw new Error(restored.status)
  const after = open(restored.value)
  const first = await saves.call(1)
  first.reply(new HttpResponse(null, { status: 204 }))
  const second = await saves.call(2)
  second.reply(new HttpResponse(null, { status: 204 }))
  await waitFor(after.app, "saved")
  expect(saves.calls.map(({ text }) => text)).toEqual(["A", "A", "B"])
  after.app.stop()
})
