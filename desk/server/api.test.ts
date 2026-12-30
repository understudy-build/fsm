import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"

import * as v from "valibot"

import {
  Change,
  Counts,
  type Identity,
  Page,
  Problem,
  Session,
  Ticket,
  pageSize,
  previewSize,
} from "../domain.ts"
import { createApi } from "./api.ts"

type Call = { method?: string; body?: unknown; headers?: Record<string, string> }

async function start(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "desk-"))
  let api = createApi({ directory })
  const server = createServer((req, res) => void api.handle(req, res)).listen(0, "127.0.0.1")
  await once(server, "listening")
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  t.after(async () => {
    api.close()
    server.closeAllConnections()
    server.close()
    await rm(directory, { recursive: true, force: true })
  })

  function browser() {
    let cookie = ""
    async function call(path: string, { method = "GET", body, headers = {} }: Call = {}) {
      const response = await fetch(`${origin}/api/${path}`, {
        method,
        headers: { cookie, ...headers },
        ...(body === undefined
          ? {}
          : { body: typeof body === "string" ? body : JSON.stringify(body) }),
      })
      const [set] = response.headers.getSetCookie()
      if (set) cookie = set.split(";")[0]!
      return response
    }
    async function get<const S extends v.GenericSchema>(
      path: string,
      { schema, ...options }: Call & { schema: S },
    ) {
      const response = await call(path, options)
      const body: unknown = await response.json()
      assert.equal(response.status, 200, JSON.stringify(body))
      return v.parse(schema, body)
    }
    async function refused(path: string, options?: Call) {
      const response = await call(path, options)
      return [response.status, v.parse(Problem, await response.json()).code] as const
    }
    const signIn = (as: Identity) =>
      get("session", { schema: Session, method: "POST", body: { as } })
    /** Resolves once the stream is open. The iterator finishes when the server ends it. */
    async function events(account: string) {
      const response = await call(`${account}/events`)
      assert.equal(response.headers.get("content-type"), "text/event-stream")
      return changes(response.body!)
    }
    async function* changes(body: ReadableStream<Uint8Array<ArrayBuffer>>) {
      let text = ""
      for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
        text += chunk
        const blocks = text.split("\n\n")
        text = blocks.pop()!
        for (const block of blocks) {
          if (block.startsWith("data: ")) yield v.parse(Change, JSON.parse(block.slice(6)))
        }
      }
    }
    return { call, get, refused, signIn, events }
  }

  return {
    origin,
    directory,
    browser,
    async agent() {
      const maya = browser()
      await maya.signIn("maya")
      return maya
    },
    restart() {
      api.close()
      api = createApi({ directory })
    },
  }
}

const aReply = (changes = {}) => ({
  key: randomUUID(),
  version: 1,
  kind: "reply",
  text: "The section is attached.",
  ...changes,
})
const post = (body: unknown) => ({ method: "POST", body })
const patch = (body: unknown) => ({ method: "PATCH", body })

void test("signing in, restarting and signing out decide who the session belongs to", async (t) => {
  const { browser, restart } = await start(t)
  const visitor = browser()
  assert.deepEqual(await visitor.get("session", { schema: Session }), { user: null })
  assert.deepEqual(await visitor.refused("aster/tickets"), [401, "unauthorized"])
  assert.deepEqual(await visitor.refused("aster/events"), [401, "unauthorized"])
  assert.deepEqual(await visitor.refused("session", post({ as: "root" })), [400, "invalid"])

  const response = await visitor.call("session", post({ as: "maya" }))
  assert.match(response.headers.get("set-cookie")!, /HttpOnly; SameSite=Strict/)
  const maya = { user: { id: "maya", name: "Maya Chen", role: "agent" } }
  assert.deepEqual(await response.json(), maya)
  restart()
  assert.deepEqual(await visitor.get("session", { schema: Session }), maya)

  assert.deepEqual(await visitor.get("session", { schema: Session, method: "DELETE" }), {
    user: null,
  })
  assert.deepEqual(await visitor.refused("aster/tickets"), [401, "unauthorized"])
})

void test("a signed-out cookie stays invalid when it is replayed", async (t) => {
  const { browser } = await start(t)
  const maya = browser()
  const response = await maya.call("session", post({ as: "maya" }))
  const cookie = response.headers.getSetCookie()[0]!.split(";")[0]!
  await maya.call("session", { method: "DELETE" })
  const replay = await browser().refused("aster/tickets", { headers: { cookie } })
  assert.deepEqual(replay, [401, "unauthorized"])
})

void test("the inbox pages through active tickets, newest first", async (t) => {
  const { agent } = await start(t)
  const maya = await agent()
  const first = await maya.get("aster/tickets", { schema: Page })
  assert.equal(first.items.length, pageSize)
  assert.deepEqual(
    [first.items[0]?.id, first.items[0]?.name, first.items[0]?.company, first.items[0]?.subject],
    [1042, "Olivia Bennett", "Northwind", "Unable to export monthly reports"],
  )

  const seen = [...first.items]
  for (let page = 2; seen.length < first.total; page++) {
    const { items } = await maya.get(`aster/tickets?page=${page}`, { schema: Page })
    assert.ok(items.length > 0)
    seen.push(...items)
  }
  assert.equal(new Set(seen.map((ticket) => ticket.id)).size, first.total)
  assert.ok(seen.every((ticket) => ticket.status !== "closed"))
  const updated = seen.map((ticket) => ticket.updated)
  assert.deepEqual(
    updated,
    updated.toSorted((a, b) => b - a),
  )
  const past = await maya.get("aster/tickets?page=99", { schema: Page })
  assert.deepEqual(past, { items: [], total: first.total })
})

void test("a row previews the last message, and only its ticket carries the history", async (t) => {
  const { agent } = await start(t)
  const maya = await agent()
  const path = "aster/tickets/1042"
  const before = await maya.get(path, { schema: Ticket })
  assert.deepEqual(
    before.messages.map((message) => message.kind),
    ["customer", "reply", "customer"],
  )
  const text = "🧾".repeat(previewSize) + " and the rest of a long reply"
  const { messages, ...properties } = await maya.get(path + "/replies", {
    schema: Ticket,
    ...post(aReply({ text })),
  })
  assert.equal(messages.at(-1)?.text, text)
  // Reads the response itself, because decoding would drop a history sent by mistake.
  const response = await maya.call("aster/tickets?q=%231042")
  assert.deepEqual(await response.json(), {
    items: [{ ...properties, preview: "🧾".repeat(previewSize) }],
    total: 1,
  })
})

void test("each filter agrees with its count, and search narrows it", async (t) => {
  const { agent } = await start(t)
  const maya = await agent()
  for (const account of ["aster", "fern"]) {
    const counts = await maya.get(`${account}/counts`, { schema: Counts })
    assert.ok(counts.all + counts.closed >= 45)
    for (const [filter, total] of Object.entries(counts)) {
      const page = await maya.get(`${account}/tickets?filter=${filter}`, { schema: Page })
      assert.ok(total > 0)
      assert.equal(page.total, total)
    }
  }
  const mine = await maya.get("aster/tickets?filter=mine", { schema: Page })
  assert.ok(mine.items.every((t) => t.assignee === "Maya Chen" && t.status !== "closed"))
  for (const q of ["%231042", "olivia+EXPORT", "northwind+monthly"]) {
    const { items } = await maya.get(`aster/tickets?q=${q}`, { schema: Page })
    assert.deepEqual(
      items.map((ticket) => ticket.id),
      [1042],
    )
  }
})

void test("a change to one account survives a restart and leaves the other alone", async (t) => {
  const { agent, restart } = await start(t)
  const maya = await agent()
  const path = "aster/tickets/1042"
  const other = await maya.get("fern/tickets/1042", { schema: Ticket })
  const before = await maya.get(path, { schema: Ticket })
  const changes = { status: "closed", assignee: null, subject: "  Export stops at 80%  " }
  const changed = await maya.get(path, { schema: Ticket, ...patch({ version: 1, ...changes }) })
  assert.deepEqual(changed, {
    ...before,
    ...changes,
    subject: "Export stops at 80%",
    version: 2,
    updated: changed.updated,
  })
  assert.ok(changed.updated > before.updated)
  const reply = post({ ...aReply(), version: changed.version })
  assert.deepEqual(await maya.refused(path + "/replies", reply), [400, "invalid"])

  restart()
  assert.deepEqual(await maya.get(path, { schema: Ticket }), changed)
  assert.deepEqual(await maya.get("fern/tickets/1042", { schema: Ticket }), other)
  assert.notEqual(other.subject, before.subject)
})

void test("of two edits to the same version, only the first is kept", async (t) => {
  const { agent } = await start(t)
  const maya = await agent()
  const path = "aster/tickets/1042"
  const responses = await Promise.all(
    ["low", "urgent"].map((priority) => maya.call(path, patch({ version: 1, priority }))),
  )
  const codes = responses.map((response) => response.status)
  assert.deepEqual(new Set(codes), new Set([200, 409]))
  assert.deepEqual(await maya.refused(`${path}/replies`, post(aReply())), [409, "conflict"])
  const ticket = await maya.get(path, { schema: Ticket })
  assert.deepEqual([ticket.version, ticket.messages.length], [2, 3])
})

void test("retrying a reply after a restart adds it once", async (t) => {
  const { agent, restart } = await start(t)
  const maya = await agent()
  const path = "aster/tickets/1042/replies"
  const body = aReply()
  const sent = await maya.get(path, { schema: Ticket, ...post(body) })
  const { author, kind, text } = sent.messages.at(-1)!
  assert.deepEqual([author, kind, text], ["Maya Chen", "reply", body.text])

  restart()
  assert.deepEqual(await maya.get(path, { schema: Ticket, ...post(body) }), sent)
  const edited = await maya.refused(path, post({ ...body, text: "Something else" }))
  assert.deepEqual(edited, [409, "conflict"])
  const note = await maya.get(path, {
    schema: Ticket,
    ...post(aReply({ version: 2, kind: "note" })),
  })
  assert.deepEqual([note.messages.length, note.messages.at(-1)?.kind], [5, "note"])
})

void test("a viewer reads tickets but cannot change them", async (t) => {
  const { browser } = await start(t)
  const alex = browser()
  await alex.signIn("alex")
  assert.equal((await alex.get("aster/tickets?filter=mine", { schema: Page })).total, 0)
  assert.equal((await alex.get("aster/counts", { schema: Counts })).mine, 0)
  const before = await alex.get("aster/tickets/1042", { schema: Ticket })
  const edit = patch({ version: 1, status: "closed" })
  assert.deepEqual(await alex.refused("aster/tickets/1042", edit), [403, "forbidden"])
  const reply = await alex.refused("aster/tickets/1042/replies", post(aReply()))
  assert.deepEqual(reply, [403, "forbidden"])
  assert.deepEqual(await alex.get("aster/tickets/1042", { schema: Ticket }), before)
})

void test("a page on another origin cannot write with the agent's cookie", async (t) => {
  const { agent, origin } = await start(t)
  const maya = await agent()
  const edit = patch({ version: 1, status: "closed" })
  const path = "aster/tickets/1042"
  const foreign = { ...edit, headers: { origin: "http://127.0.0.1:1" } }
  assert.deepEqual(await maya.refused(path, foreign), [403, "forbidden"])
  assert.equal(
    (await maya.get(path, { schema: Ticket, ...edit, headers: { origin } })).status,
    "closed",
  )
})

void test("malformed requests and unknown addresses are refused", async (t) => {
  const { agent } = await start(t)
  const maya = await agent()
  const ticket = "aster/tickets/1042"
  const invalid: [string, Call?][] = [
    ["aster/tickets?filter=stale"],
    ["aster/tickets?page=0"],
    ["aster/tickets?page=1.5"],
    [`aster/tickets?q=${"a".repeat(121)}`],
    ["aster/tickets/latest"],
    [ticket, patch("{")],
    [ticket, patch({ version: 1 })],
    [ticket, patch({ version: 1, id: 7 })],
    [`${ticket}/replies`, post(aReply({ text: "  " }))],
    [`${ticket}/replies`, post(aReply({ text: "a".repeat(100_000) }))],
  ]
  for (const [path, options] of invalid) {
    assert.deepEqual(await maya.refused(path, options), [400, "invalid"], path)
  }
  const missing: [string, Call?][] = [
    ["birch/tickets"],
    ["aster/reports"],
    ["aster/tickets/7"],
    ["aster/tickets/7", patch({ version: 1, status: "open" })],
    [`${ticket}/replies/1`, post(aReply())],
  ]
  for (const [path, options] of missing) {
    assert.deepEqual(await maya.refused(path, options), [404, "missing"], path)
  }
})

void test("a write that cannot be saved is reported and changes nothing", async (t) => {
  const { agent, directory } = await start(t)
  const log = t.mock.method(console, "error", () => {})
  const maya = await agent()
  await rm(directory, { recursive: true })
  const edit = patch({ version: 1, status: "closed" })
  assert.deepEqual(await maya.refused("aster/tickets/1042", edit), [500, "failure"])
  assert.equal(log.mock.callCount(), 1)
  const ticket = await maya.get("aster/tickets/1042", { schema: Ticket })
  assert.deepEqual([ticket.version, ticket.status], [1, "open"])
})

void test("streams report writes to their own account and end on sign-out", async (t) => {
  const { agent, browser } = await start(t)
  const maya = await agent()
  const alex = browser()
  await alex.signIn("alex")
  const own = await maya.events("aster")
  const watching = await alex.events("aster")

  await maya.get("fern/tickets/1042", {
    schema: Ticket,
    ...patch({ version: 1, status: "pending" }),
  })
  const body = aReply()
  await maya.get("aster/tickets/1041/replies", { schema: Ticket, ...post(body) })
  assert.deepEqual(await own.next(), { done: false, value: { id: 1041, version: 2 } })
  assert.deepEqual(await watching.next(), { done: false, value: { id: 1041, version: 2 } })

  await maya.get("aster/tickets/1041/replies", { schema: Ticket, ...post(body) })
  await maya.get("aster/tickets/1042", {
    schema: Ticket,
    ...patch({ version: 1, status: "pending" }),
  })
  assert.deepEqual((await own.next()).value, { id: 1042, version: 2 })

  await maya.call("session", { method: "DELETE" })
  assert.equal((await own.next()).done, true)
  assert.deepEqual((await watching.next()).value, { id: 1042, version: 2 })
})
