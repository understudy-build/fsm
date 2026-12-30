import assert from "node:assert/strict"
import { resolve } from "node:path"
import { after, test } from "node:test"

import { chromium } from "playwright"

import { compile, serve } from "./build.mjs"
import { checkScale } from "./scale.mjs"

const files = await compile(resolve(import.meta.dirname, "fixture.ts"))
const report = "reports/index.tsx"
const reportPath = [...files.keys()].find((key) => files.get(key).sources.includes(report))
assert.ok(reportPath)
const browser = await chromium.launch()
after(() => browser.close())

async function pause(page) {
  page.setDefaultTimeout(10_000)
  await page.clock.install({ time: new Date("2026-01-01T10:00:00Z") })
  await page.clock.pauseAt(new Date("2026-01-01T10:01:00Z"))
}

async function open(t) {
  const page = await browser.newPage()
  const errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await pause(page)
  const loaded = await serve(page, {
    files,
    script: 'window.desk = app.run(document.querySelector("main"))',
  })
  const button = (name) => page.getByRole("button", { name, exact: true })
  const click = (name) => button(name).click()
  const field = page.getByRole("textbox", { name: "Reply" })
  const ticket = (id) =>
    page
      .getByRole("navigation", { name: "Conversations" })
      .getByRole("button", { name: new RegExp(`#${id}`) })
      .click()
  const wait = (text) => page.getByText(text, { exact: true }).first().waitFor()
  const history = () => page.evaluate(() => window.desk.history)
  const events = async () => (await history())[0].events
  const queries = () => page.evaluate(() => window.desk.queries())
  const advance = (ms) => page.clock.fastForward(ms)
  await wait("Change my address")
  await field.waitFor()
  return { page, click, button, field, ticket, wait, queries, history, events, advance, loaded }
}

void test("undo restores the right draft and switching accounts preserves the first deadline", async (t) => {
  const { page, click, field, ticket, events, wait, advance, queries, history } = await open(t)
  await field.fill("Aster private text")
  await click("Queue reply")
  await advance(2000)
  await ticket(1043)
  await field.fill("Keep me")
  await click("Queue reply")
  await ticket(1044)
  const tray = page.getByRole("complementary", { name: "Account outbox" })
  assert.equal(await tray.getByRole("button", { name: /Undo reply/ }).count(), 2)
  await click("Undo reply to #1043")
  await ticket(1043)
  assert.equal(await field.inputValue(), "Keep me")
  await click("Fern")
  await wait("Store credit")
  assert.notEqual(await field.inputValue(), "Aster private text")
  assert.equal(await tray.getByRole("button").count(), 0)
  await advance(2999)
  assert(!(await events()).includes("posting 1042"))
  await advance(1)
  assert((await events()).includes("posting 1042"))
  await advance(650)
  await advance(2000)
  assert((await events()).includes("sent 1042"))
  assert(!(await events()).includes("posting 1043"))
  assert.deepEqual((await history())[1], { account: "Fern", events: ["read 1042"] })
  await click("Aster")
  await wait("You · Aster private text")
  assert.equal((await events()).filter((x) => x === "read 1042").length, 1)
  assert.deepEqual(
    (await queries()).filter((q) => q.readers),
    [{ key: ["ticket", "Aster", 1042], readers: 2 }],
  )
})

void test("close flushes a held reply, then joins an in-flight retry after failure", async (t) => {
  const { page, click, field, events, wait, advance, button, ticket } = await open(t)
  await field.fill("Restore this")
  assert(await button("Close ticket").isDisabled())
  await click("Fail next reply")
  await click("Queue reply")
  await click("Close ticket")
  assert(await field.isDisabled())
  assert(await button("Close ticket").isDisabled())
  assert.equal(await button("Undo reply").count(), 0)
  assert.deepEqual(await events(), ["read 1042", "posting 1042"])
  await ticket(1043)
  await click("Close ticket")
  await wait("Conversation closed")
  await advance(650)
  await ticket(1042)
  await page.getByRole("alert").waitFor()
  assert.equal(await field.inputValue(), "Restore this")
  assert(!(await events()).includes("closed 1042"))
  await click("Retry reply")
  await advance(5000)
  await click("Close ticket")
  await advance(650)
  await wait("Conversation closed")
  assert.deepEqual(await events(), [
    "read 1042",
    "posting 1042",
    "read 1043",
    "closed 1043",
    "failed 1042",
    "posting 1042",
    "sent 1042",
    "closed 1042",
  ])
})

void test("sign-out removes only the departing account and aborts its pending close", async (t) => {
  const { page, click, field, wait, advance, ticket, history, queries } = await open(t)
  await field.fill("Aster only")
  await click("Queue reply")
  await ticket(1043)
  await click("Queue reply")
  await click("Fern")
  await field.fill("Keep this")
  await click("Queue reply")
  await click("Aster")
  await click("Close ticket")
  await click("Sign out")
  await wait("Store credit")
  assert.deepEqual(await queries(), [{ key: ["ticket", "Fern", 1042], readers: 2 }])
  await advance(5000)
  await advance(650)
  await wait("You · Keep this")
  assert.deepEqual(await history(), [
    { account: "Aster", events: ["read 1042", "read 1043", "posting 1042", "aborted 1042"] },
    { account: "Fern", events: ["read 1042", "posting 1042", "sent 1042"] },
  ])
  await click("Sign out")
  await page.getByRole("navigation", { name: "Sign in" }).waitFor()
  assert.deepEqual(await queries(), [])
  await click("Sign in to Aster")
  assert.notEqual(await field.inputValue(), "Aster only")
  assert.deepEqual((await history())[2], { account: "Aster", events: ["read 1042"] })
})

void test("a failing cache listener cannot block shutdown of the other accounts", async (t) => {
  const { page, click, history, queries, advance } = await open(t)
  for (const account of ["Aster", "Fern"]) {
    await click(account)
    await click("Queue reply")
    await click("Close ticket")
  }
  await page.evaluate(() => window.desk.failRelease())
  await assert.rejects(
    page.evaluate(() => window.desk.stop()),
    /Desk cleanup failed/,
  )
  await page.evaluate(() => window.desk.stop())
  await advance(6000)
  assert.equal(await page.getByRole("main").textContent(), "")
  assert.deepEqual(await queries(), [])
  for (const session of await history()) {
    assert.deepEqual(session.events, ["read 1042", "posting 1042", "aborted 1042"])
  }
})

async function holdReports({ page, click }) {
  const url = new URL(reportPath, page.url()).href
  const gate = Promise.withResolvers()
  await page.route(url, async (route) => {
    if ((await gate.promise) === "fail") return route.abort()
    return route.fallback()
  })
  const requested = page.waitForRequest(url)
  await click("Reports")
  await requested
  return async (result) => {
    gate.resolve(result)
    // Wait for this exact module request to settle before checking a superseded route.
    const loaded = await page.evaluate(
      (url) =>
        import(url).then(
          () => true,
          () => false,
        ),
      url,
    )
    assert.equal(loaded, result === "load")
  }
}

void test("a late report cannot replace another inbox and the shared chunk follows the selected account", async (t) => {
  const desk = await open(t)
  const { page, click, wait, loaded, queries, advance } = desk
  assert(!loaded.includes(report))
  await click("Queue reply")
  const finish = await holdReports(desk)
  await click("Fern")
  await finish("load")
  await wait("Store credit")
  await click("Reports")
  await wait("Delivery report")
  assert((await queries()).every((query) => query.readers === 0))
  const total = (name) => page.getByRole("status", { name }).textContent()
  assert.equal(await total("Pending"), "0")
  await click("Aster")
  await page.getByRole("button", { name: "Aster", pressed: true }).waitFor()
  assert.equal(await total("Pending"), "1")
  await advance(5000)
  await advance(650)
  assert.equal(await total("Delivered"), "1")
  assert.equal(loaded.filter((source) => source === report).length, 1)
})

void test("a failed report leaves the account tray and inbox available", async (t) => {
  const desk = await open(t)
  const { page, click, field, advance, events } = desk
  await field.fill("Recover this")
  await click("Queue reply")
  const finish = await holdReports(desk)
  await finish("fail")
  await page.getByRole("alert").waitFor()
  await click("Undo reply to #1042")
  await click("Inbox")
  assert.equal(await field.inputValue(), "Recover this")
  await advance(6000)
  assert.deepEqual(await events(), ["read 1042"])
})

for (const result of ["load", "fail"]) {
  void test(`late report ${result} after sign-out cannot restore the account`, async (t) => {
    const desk = await open(t)
    const finish = await holdReports(desk)
    await desk.click("Sign out")
    await finish(result)
    await desk.button("Sign in to Aster").waitFor()
    assert.deepEqual(await desk.queries(), [])
    assert.equal((await desk.history()).length, 1)
  })
}

void test("shutdown discards a pending report and the held deadline", async (t) => {
  const desk = await open(t)
  await desk.click("Queue reply")
  const finish = await holdReports(desk)
  await desk.page.evaluate(() => window.desk.stop())
  await finish("load")
  await desk.advance(5000)
  assert.equal(await desk.page.getByRole("main").textContent(), "")
  assert.deepEqual(await desk.queries(), [])
  assert.deepEqual(await desk.history(), [{ account: "Aster", events: ["read 1042"] }])
})

void test("paging renders four rows, releases the old readers and respects cache expiry", async (t) => {
  const { page, button, wait, queries, advance } = await open(t)
  const elements = () => page.getByRole("main").locator("*").count()
  const before = await elements()
  await button("Next page").evaluate((next) => {
    for (let i = 0; i < 100; i++) next.click()
  })
  await wait("401–404 of 10,000")
  const rows = page
    .getByRole("navigation", { name: "Conversations" })
    .getByRole("button", { name: /#\d+/ })
  assert.equal(await rows.count(), 4)
  assert.equal(await elements(), before)
  const tickets = await queries()
  assert.equal(tickets.length, 101)
  const current = [{ key: ["ticket", "Aster", 1442], readers: 2 }]
  assert.deepEqual(
    tickets.filter((query) => query.readers),
    current,
  )
  await advance(60_001)
  assert.deepEqual(await queries(), current)
})

void test("the single-file demo supports offline navigation and undo", async (t) => {
  const offline = await compile(resolve(import.meta.dirname, "demo.ts"), "iife")
  assert.equal(offline.size, 1)
  const page = await browser.newPage({ offline: true })
  t.after(() => page.close())
  await pause(page)
  await page.setContent(`<!doctype html><body><script>${offline.get("/app.js").code}</script>`)
  const click = (name) => page.getByRole("button", { name, exact: true }).click()
  const field = page.getByRole("textbox", { name: "Reply" })
  await field.fill("Offline draft")
  await click("Queue reply")
  await click("Reports")
  await page.getByRole("heading", { name: "Delivery report" }).waitFor()
  await click("Undo reply to #1042")
  await click("Inbox")
  assert.equal(await field.inputValue(), "Offline draft")
  assert(await field.isEnabled())
})

void test("200 screens load by domain and a missing service breaks only its route", () =>
  checkScale(browser))
