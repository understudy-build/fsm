import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"

import { QueryClient } from "@tanstack/query-core"
import * as f from "@understudy-build/fsm"

import type { Account, Page, Patch, Problem, Summary, Ticket } from "../domain.ts"
import { dialog } from "./dialog.ts"
import { saves } from "./saves.ts"

function ticket(delta: Partial<Ticket> = {}): Ticket {
  return {
    id: 7,
    version: 1,
    subject: "Refund",
    name: "Ada",
    email: "ada@example.org",
    company: "Pier",
    status: "open",
    priority: "normal",
    assignee: null,
    updated: 1,
    messages: [],
    ...delta,
  }
}

function summary(delta: Partial<Summary> = {}): Summary {
  const { messages: _, ...properties } = ticket()
  return { ...properties, preview: "Where is my refund?", ...delta }
}

function problem(code: Problem["code"]) {
  return Object.assign(new Error(code), { code })
}

// The PATCH stub answers when the test says so. Everything above it is real.
function desk(t: TestContext, account: Account = "aster") {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  const detail = ["desk", account, "ticket", 7]
  const list = ["desk", account, "list", { q: "", filter: "all", page: 1 }]
  const other = summary({ id: 8, subject: "Other" })
  client.setQueryData(detail, ticket())
  client.setQueryData(list, { items: [summary(), other], total: 2 })
  const requests: ({ body: Patch; signal: AbortSignal } & PromiseWithResolvers<Ticket>)[] = []
  const refreshed: number[] = []
  const jobs = saves({
    account,
    client,
    patch(_, request) {
      const reply = Promise.withResolvers<Ticket>()
      requests.push({ ...request, ...reply })
      return reply.promise
    },
    refresh: (id) => refreshed.push(id),
  })
  t.after(() => {
    jobs.stop()
    client.clear()
  })
  return {
    client,
    detail,
    list,
    jobs,
    requests,
    refreshed,
    activity: jobs.activity(7),
    shown: () => client.getQueryData<Ticket>(detail)!,
    row: () => client.getQueryData<Page>(list)!.items[0]!,
  }
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

void test("a change shows in the ticket and the list before the server answers", async (t) => {
  const { jobs, shown, row, requests, refreshed, activity, client, list } = desk(t)
  const saved = jobs.save(shown(), { priority: "urgent" })
  assert.equal(shown().priority, "urgent")
  assert.equal(row().priority, "urgent")
  assert.equal(client.getQueryData<Page>(list)!.items[1]!.priority, "normal")
  assert.deepEqual(activity.get(), { kind: "saving" })
  assert.deepEqual(requests[0]!.body, { version: 1, priority: "urgent" })
  requests[0]!.resolve(ticket({ version: 2, priority: "urgent" }))
  assert.deepEqual(await saved, { status: "saved" })
  assert.equal(shown().version, 2)
  assert.deepEqual(activity.get(), { kind: "idle" })
  assert.deepEqual(refreshed, [7])
})

void test("a failure keeps ticket data that arrived during the save", async (t) => {
  const { jobs, shown, row, requests, client, detail, refreshed } = desk(t)
  const saved = jobs.save(shown(), { priority: "urgent" })
  client.setQueryData(detail, ticket({ version: 2, subject: "Refund twice", priority: "low" }))
  assert.equal(shown().priority, "urgent")
  assert.equal(shown().subject, "Refund twice")
  requests[0]!.reject(problem("conflict"))
  await saved
  assert.equal(shown().priority, "low")
  assert.equal(shown().subject, "Refund twice")
  assert.equal(row().priority, "low")
  assert.deepEqual(refreshed, [7])
})

void test("a refetch from before the save cannot hide the change", async (t) => {
  const { jobs, shown, row, requests, client, list } = desk(t)
  const saved = jobs.save(shown(), { status: "closed" })
  await client.query({
    queryKey: list,
    queryFn: async () => ({ items: [summary()], total: 1 }),
  })
  assert.equal(row().status, "closed")
  requests[0]!.resolve(ticket({ version: 2, status: "closed" }))
  await saved
  assert.equal(row().status, "closed")
})

void test("a newer row that arrives during a save is what a failure restores", async (t) => {
  const { jobs, shown, row, requests, client, list } = desk(t)
  const saved = jobs.save(shown(), { priority: "urgent" })
  const newer = summary({ version: 2, priority: "low", preview: "Any news?" })
  client.setQueryData(list, { items: [newer], total: 1 })
  assert.deepEqual(row(), { ...newer, priority: "urgent" })
  requests[0]!.reject(problem("conflict"))
  await saved
  assert.deepEqual(row(), newer)
  // The open ticket adopts the newer fields and keeps its version until its own request answers.
  assert.deepEqual(shown(), ticket({ priority: "low" }))
})

void test("a slow response cannot replace a newer ticket", async (t) => {
  const { jobs, shown, requests, client, detail } = desk(t)
  const saved = jobs.save(shown(), { priority: "high" })
  client.setQueryData(detail, ticket({ version: 3, priority: "low" }))
  requests[0]!.resolve(ticket({ version: 2, priority: "high" }))
  await saved
  assert.equal(shown().version, 3)
  assert.equal(shown().priority, "low")
})

void test("quick changes wait for the first save, then go out together", async (t) => {
  const { jobs, shown, requests, refreshed } = desk(t)
  const first = jobs.save(shown(), { priority: "high" })
  const second = jobs.save(shown(), { status: "pending" })
  const third = jobs.save(shown(), { assignee: "Jon Bell" })
  assert.equal(requests.length, 1)
  requests[0]!.resolve(ticket({ version: 2, priority: "high" }))
  await first
  await tick()
  assert.equal(shown().status, "pending")
  assert.deepEqual(requests[1]!.body, { version: 2, status: "pending", assignee: "Jon Bell" })
  assert.deepEqual(refreshed, [])
  requests[1]!.resolve(
    ticket({ version: 3, priority: "high", status: "pending", assignee: "Jon Bell" }),
  )
  assert.deepEqual(await Promise.all([second, third]), [{ status: "saved" }, { status: "saved" }])
  assert.deepEqual(refreshed, [7])
})

void test("a waiting change still conflicts with another agent's save", async (t) => {
  const { jobs, shown, requests, client, detail } = desk(t)
  const first = jobs.save(shown(), { priority: "high" })
  void jobs.save(shown(), { status: "pending" })
  client.setQueryData(detail, ticket({ version: 3, priority: "high", status: "closed" }))
  requests[0]!.resolve(ticket({ version: 2, priority: "high" }))
  await first
  await tick()
  assert.equal(requests[1]!.body.version, 2)
})

void test("retry sends every change the failure dropped, against the latest version", async (t) => {
  const { jobs, shown, requests, client, detail, activity } = desk(t)
  const first = jobs.save(shown(), { priority: "high" })
  void jobs.save(shown(), { status: "pending" })
  requests[0]!.reject(problem("offline"))
  assert.deepEqual(await first, {
    status: "failed",
    problem: { code: "offline", message: "offline" },
  })
  assert.equal(shown().priority, "normal")
  assert.equal(shown().status, "open")
  assert.equal(activity.get().kind, "failed")
  client.setQueryData(detail, ticket({ version: 5 }))
  jobs.retry(shown())
  assert.deepEqual(requests[1]!.body, { version: 5, priority: "high", status: "pending" })
  assert.equal(activity.get().kind, "saving")
})

void test("an unrecognised rejection becomes a generic failure the user can dismiss", async (t) => {
  const { jobs, shown, requests, activity } = desk(t)
  const saved = jobs.save(shown(), { priority: "high" })
  requests[0]!.reject(new Error("socket hang up"))
  const outcome = await saved
  assert(outcome.status === "failed")
  assert.equal(outcome.problem.code, "failure")
  assert(!outcome.problem.message.includes("socket"))
  jobs.dismiss(7)
  assert.deepEqual(activity.get(), { kind: "idle" })
})

void test("stopping aborts the request, restores the ticket and ignores the reply", async (t) => {
  const { jobs, shown, requests, refreshed } = desk(t)
  const saved = jobs.save(shown(), { priority: "high" })
  jobs.stop()
  assert(requests[0]!.signal.aborted)
  assert.deepEqual(await saved, { status: "stopped" })
  assert.equal(shown().priority, "normal")
  requests[0]!.resolve(ticket({ version: 2, priority: "high" }))
  await tick()
  assert.equal(shown().priority, "normal")
  assert.deepEqual(refreshed, [])
  assert.deepEqual(await jobs.save(shown(), { status: "closed" }), { status: "stopped" })
  assert.equal(requests.length, 1)
})

void test("the same ticket number in another account is untouched", (t) => {
  const { jobs, shown, client } = desk(t)
  const fern = ["desk", "fern", "ticket", 7]
  client.setQueryData(fern, ticket())
  void jobs.save(shown(), { priority: "high" })
  assert.equal(client.getQueryData<Ticket>(fern)!.priority, "normal")
})

function form(t: TestContext) {
  const page = desk(t)
  const session = f.actor(dialog, {
    resources: { subject: f.slot({ focus() {} }) },
    tasks: { save: ({ ticket, change }) => page.jobs.save(ticket, change) },
  })
  t.after(() => session.stop())
  session.attempt("edit", page.shown())
  return {
    ...page,
    state: () => session.get().state,
    notice: () => (session.view.state === "editing" ? session.view.data.notice : undefined),
    change: (change: Parameters<typeof page.jobs.save>[1]) => session.attempt("change", change),
    submit: () => session.attempt("submit", page.shown()),
  }
}

void test("the form sends only touched fields and closes once saved", async (t) => {
  const { change, submit, state, requests, client, detail } = form(t)
  change({ subject: "  Refund twice " })
  client.setQueryData(detail, ticket({ version: 2, priority: "high" }))
  submit()
  assert.equal(state(), "saving")
  assert.deepEqual(requests[0]!.body, { version: 2, subject: "Refund twice" })
  requests[0]!.resolve(ticket({ version: 3, priority: "high", subject: "Refund twice" }))
  await tick()
  assert.equal(state(), "closed")
})

void test("the form refuses an empty or long subject without a request", (t) => {
  const { change, submit, notice, requests } = form(t)
  change({ subject: "   " })
  submit()
  assert.deepEqual(notice(), { kind: "invalid", message: "Enter a subject." })
  change({ subject: "x".repeat(121) })
  assert.equal(notice(), undefined)
  submit()
  assert.deepEqual(notice(), { kind: "invalid", message: "Use 120 characters or fewer." })
  assert.equal(requests.length, 0)
})

void test("the form closes without a request when nothing changed", (t) => {
  const { change, submit, state, requests } = form(t)
  change({ subject: "Refund " })
  submit()
  assert.equal(state(), "closed")
  assert.equal(requests.length, 0)
})

void test("a field changed by both people asks before it overwrites", (t) => {
  const { change, submit, notice, state, requests, client, detail } = form(t)
  change({ subject: "Mine" })
  client.setQueryData(detail, ticket({ version: 2, subject: "Theirs" }))
  submit()
  const shown = notice()
  assert(shown?.kind === "problem")
  assert.equal(shown.problem.code, "conflict")
  assert.equal(requests.length, 0)
  submit()
  assert.equal(state(), "saving")
  assert.deepEqual(requests[0]!.body, { version: 2, subject: "Mine" })
})

void test("a rejected form keeps the draft and restores the ticket", async (t) => {
  const { change, submit, notice, state, shown, requests } = form(t)
  change({ subject: "Mine" })
  submit()
  assert.equal(shown().subject, "Mine")
  requests[0]!.reject(problem("conflict"))
  await tick()
  assert.equal(state(), "editing")
  assert.equal(notice()?.kind, "problem")
  assert.equal(shown().subject, "Refund")
  submit()
  assert.equal(requests[1]!.body.subject, "Mine")
})
