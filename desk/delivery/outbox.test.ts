import assert from "node:assert/strict"
import { type TestContext, test } from "node:test"

import type { Problem, Reply, Ticket, User } from "../domain.ts"
import { outbox } from "./outbox.ts"

const maya: User = { id: "maya", name: "Maya Chen", role: "agent" }
const key = "relay:delivery:aster:maya"

function ticket(changes: Partial<Ticket> = {}): Ticket {
  return {
    id: 1042,
    version: 3,
    subject: "Change my address",
    name: "Iris Vale",
    email: "iris@example.test",
    company: "Vale",
    status: "open",
    priority: "normal",
    assignee: null,
    updated: 0,
    messages: [],
    ...changes,
  }
}

function problem(code: Problem["code"]) {
  return Object.assign(new Error(`desk said ${code}`), { code })
}

/** One browser profile. Each `visit` is a page load that shares its storage. */
function browser(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_700_000_000_000 })
  const entries = new Map<string, string>()
  const listeners = new Set<() => void>()
  const sent: { id: number; body: Reply; signal: AbortSignal }[] = []
  const refreshed: number[] = []
  let connected = true
  let full = false
  let answer: () => Promise<Ticket> = async () => ticket({ version: 4 })
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem(key: string, value: string) {
      if (full) throw new DOMException("full", "QuotaExceededError")
      entries.set(key, value)
    },
    removeItem: (key: string) => void entries.delete(key),
  }
  return {
    entries,
    sent,
    refreshed,
    fill: () => void (full = true),
    answer: (next: () => Promise<Ticket>) => void (answer = next),
    connect(value: boolean) {
      connected = value
      for (const notify of listeners) notify()
    },
    async wait(ms: number) {
      t.mock.timers.tick(ms)
      await new Promise((resolve) => setImmediate(resolve))
    },
    visit({ user = maya, account = "aster" }: { user?: User; account?: "aster" | "fern" } = {}) {
      const work = outbox({
        account,
        user,
        send(id, request) {
          sent.push({ id, ...request })
          return answer()
        },
        refresh: (id) => refreshed.push(id),
        storage: () => storage,
        online: {
          get: () => connected,
          subscribe(notify) {
            listeners.add(notify)
            return () => listeners.delete(notify)
          },
        },
      })
      t.after(work.stop)
      return work
    },
  }
}

function write(work: ReturnType<typeof outbox>, text: string) {
  const target = ticket()
  work.open(target.id).view.send.write?.(text)
  return work.queue(target)
}
const read = (work: ReturnType<typeof outbox>) => work.open(1042).get()

void test("a reload keeps the original undo deadline and the undone text", async (t) => {
  const page = browser(t)
  const first = page.visit()
  write(first, "On its way")
  await page.wait(3_000)
  first.stop()

  const second = page.visit()
  assert.equal(second.count.get(), 1)
  await page.wait(1_999)
  assert.equal(page.sent.length, 0)
  second.open(1042).view.send.withdraw?.()
  await page.wait(60_000)
  assert.equal(page.sent.length, 0)
  assert.deepEqual(read(page.visit()), {
    state: "draft",
    data: { kind: "reply", reply: "On its way", note: "" },
  })
})

void test("delivery clears only the sent mode and refreshes the conversation", async (t) => {
  const page = browser(t)
  const work = page.visit()
  work.open(1042).view.send.choose?.("note")
  work.open(1042).view.send.write?.("Internal only")
  work.open(1042).view.send.choose?.("reply")
  write(work, "  Hello  ")
  await page.wait(5_000)
  const [request] = page.sent
  assert.deepEqual(
    { ...request?.body, key: "" },
    { key: "", version: 3, kind: "reply", text: "Hello" },
  )
  assert.deepEqual(read(work).data, { kind: "reply", reply: "", note: "Internal only" })
  assert.equal(work.count.get(), 0)
  assert.deepEqual(page.refreshed, [1042])
})

void test("an offline message waits without an attempt and leaves on reconnect", async (t) => {
  const page = browser(t)
  const work = page.visit()
  page.connect(false)
  write(work, "Later")
  await page.wait(60_000)
  assert.equal(page.sent.length, 0)
  page.connect(true)
  await page.wait(0)
  assert.equal(page.sent.length, 1)
  assert.equal(work.count.get(), 0)
})

void test("a lost answer is retried with the same key until the desk confirms", async (t) => {
  const page = browser(t)
  const work = page.visit()
  page.answer(() => Promise.reject(problem("offline")))
  write(work, "Once")
  await page.wait(5_000)
  assert.equal(work.count.get(), 1)
  page.answer(async () => ticket({ version: 4 }))
  await page.wait(10_000)
  assert.deepEqual(page.sent[0]?.body, page.sent[1]?.body)
  assert.equal(work.count.get(), 0)
})

void test("closing the page mid-request aborts it and repeats the same request on return", async (t) => {
  const page = browser(t)
  const work = page.visit()
  page.answer(() => new Promise(() => {}))
  write(work, "Mid-flight")
  await page.wait(5_000)
  work.stop()
  assert(page.sent[0]?.signal.aborted)
  page.answer(async () => ticket({ version: 4 }))
  const next = page.visit()
  await page.wait(0)
  assert.deepEqual(page.sent[0]?.body, page.sent[1]?.body)
  assert.equal(next.count.get(), 0)
})

void test("a request without an answer is abandoned and retried", async (t) => {
  const page = browser(t)
  const work = page.visit()
  page.answer(() => new Promise(() => {}))
  write(work, "Silence")
  await page.wait(5_000)
  await page.wait(30_000)
  assert(page.sent[0]?.signal.aborted)
  await page.wait(10_000)
  assert.equal(page.sent[1]?.body.key, page.sent[0]?.body.key)
})

void test("a version conflict waits for the agent to accept a newer version", async (t) => {
  const page = browser(t)
  const work = page.visit()
  page.answer(() => Promise.reject(problem("conflict")))
  write(work, "Still right")
  await page.wait(5_000)
  await page.wait(60_000)
  assert.equal(page.sent.length, 1)
  assert.deepEqual(page.refreshed, [1042])
  assert.equal(work.open(1042).view.send.accept?.(3).status, "refused")
  page.answer(async () => ticket({ version: 8 }))
  work.open(1042).view.send.accept?.(7)
  await page.wait(0)
  assert.deepEqual(page.sent[1]?.body, { ...page.sent[0]?.body, version: 7 })
  assert.equal(work.count.get(), 0)
})

void test("a refused message keeps its reason and text across a reload, then retries", async (t) => {
  const page = browser(t)
  const first = page.visit()
  page.answer(() => Promise.reject(problem("failure")))
  write(first, "Try me")
  await page.wait(5_000)
  first.stop()
  const work = page.visit()
  const saved = read(work)
  assert(saved.state === "failed")
  assert.deepEqual(saved.data.problem, { code: "failure", message: "desk said failure" })
  assert(saved.data.uncertain)
  page.answer(async () => ticket({ version: 4 }))
  work.open(1042).view.send.retry?.()
  await page.wait(0)
  assert.equal(page.sent[1]?.body.key, page.sent[0]?.body.key)
  assert.equal(work.count.get(), 0)
})

void test("viewers, closed tickets and invalid text cannot be queued", (t) => {
  const page = browser(t)
  const work = page.visit()
  assert.match(write(work, "  ") ?? "", /Write a message/)
  assert.match(write(work, "x".repeat(4_001)) ?? "", /4,000/)
  work.open(1042).view.send.write?.("Hi")
  assert.match(work.queue(ticket({ status: "closed" })) ?? "", /Reopen/)
  const viewer = page.visit({ user: { id: "alex", name: "Alex Reed", role: "viewer" } })
  assert.match(write(viewer, "Hi") ?? "", /view-only/)
  assert.equal(work.count.get() + viewer.count.get(), 0)
})

void test("a message queued before losing the agent role is not sent", async (t) => {
  const page = browser(t)
  const first = page.visit()
  write(first, "Too late")
  first.stop()
  const work = page.visit({ user: { ...maya, role: "viewer" } })
  await page.wait(60_000)
  assert.equal(read(work).state, "failed")
  assert.equal(page.sent.length, 0)
})

void test("logout clears one identity and leaves the other accounts", async (t) => {
  const page = browser(t)
  const aster = page.visit()
  const fern = page.visit({ account: "fern" })
  write(aster, "Aster")
  write(fern, "Fern")
  aster.stop()
  aster.clear()
  await page.wait(5_000)
  assert.deepEqual(
    page.sent.map(({ body }) => body.text),
    ["Fern"],
  )
  assert.equal(page.visit().count.get(), 0)
  assert(!page.entries.has(key))
})

void test("unreadable data is set aside, and full storage is reported while delivery continues", async (t) => {
  const page = browser(t)
  const newer = JSON.stringify({ format: 2, tickets: [] })
  page.entries.set(key, newer)
  const work = page.visit()
  assert.equal(work.storage.get(), "unreadable")
  assert.equal(page.entries.get(key + ":unreadable"), newer)
  page.fill()
  write(work, "Memory only")
  assert.equal(work.storage.get(), "unsaved")
  await page.wait(5_000)
  assert.equal(page.sent.length, 1)
})
