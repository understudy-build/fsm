import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"

import { chromium, firefox, webkit } from "playwright"

import { relay } from "./serve.ts"
import { seed } from "./server/seed.ts"

const engine = process.env.RELAY_BROWSER ?? "chromium"
const browsers = new Map([
  ["chromium", chromium],
  ["firefox", firefox],
  ["webkit", webkit],
])
const launcher = browsers.get(engine)
assert.ok(launcher, "Set RELAY_BROWSER to chromium, firefox or webkit")
const browser = await launcher.launch()
after(() => browser.close())

const original = "Unable to export monthly reports"
const second = "Charged twice for the December invoice"
const third = "Dashboard shows yesterday's sales"
const button = (parent, name) => parent.getByRole("button", { name, exact: true })
const heading = (page, name) => page.getByRole("heading", { name, exact: true })
const reply = (page) => page.getByRole("textbox", { name: "Reply" })
const conversation = (page) => page.getByRole("region", { name: "Conversation" })
const opening = (page) => page.getByText("Opening conversation…")

/** Holds matching requests on the wire until the test releases them. */
async function hold(page, url) {
  const gate = Promise.withResolvers()
  await page.route(url, async (route) => {
    await gate.promise
    // The app abandons a request when the agent moves on. It can no longer be answered.
    await route.continue().catch(() => {})
  })
  return gate.resolve
}
const abandoned = (page, part) =>
  page.waitForEvent("requestfailed", (request) => request.url().includes(part))

/** Repeats the sample tickets with long histories, in the format the server keeps on disk. */
function busyWorkspace({ copies, history }) {
  const tickets = seed(Date.now())
  const aster = Array.from({ length: copies }, (_, copy) =>
    tickets.aster.map((ticket, index) => {
      const id = 9000 - copy * tickets.aster.length - index
      const updated = Date.now() - (9000 - id) * 60_000
      const messages = Array.from({ length: history }, (_, position) => ({
        id: `${id}-${position}`,
        author: position % 2 ? "Maya Chen" : ticket.name,
        kind: position % 2 ? "reply" : "customer",
        text: `Update ${position + 1} of ${history} on #${id}. ${"More detail follows. ".repeat(20)}`,
        at: updated - (history - position) * 60_000,
      }))
      return { ...ticket, id, updated, messages, subject: `${ticket.subject} (${id})` }
    }),
  ).flat()
  return { ...tickets, aster }
}

async function desk(t, tickets) {
  const directory = await mkdtemp(join(tmpdir(), "relay-"))
  if (tickets)
    await writeFile(join(directory, "desk.json"), JSON.stringify({ sessions: [], tickets }))
  const app = relay(directory)
  const pages = []
  const errors = []
  t.after(async () => {
    await Promise.all(pages.map((page) => page.close()))
    await app.close()
    await rm(directory, { recursive: true })
    assert.deepEqual(errors, [])
  })
  const baseURL = await app.listen()
  return async ({ path = "/", viewport, as = /Maya Chen/ } = {}) => {
    const page = await browser.newPage({ baseURL, viewport })
    pages.push(page)
    page.setDefaultTimeout(5000)
    page.on("pageerror", (error) => errors.push(error.message))
    await page.clock.install()
    await page.goto(path)
    await page.getByRole("button", { name: as }).click()
    return page
  }
}

void test("search, keyboard selection, history, pagination and the lazy report share a URL", async (t) => {
  const open = await desk(t)
  const page = await open()
  await heading(page, original).waitFor()
  await page.waitForURL("**/aster/inbox/1042")
  await page.keyboard.press("j")
  await heading(page, second).waitFor()
  await page.goBack()
  await heading(page, original).waitFor()
  await page.goForward()
  await heading(page, second).waitFor()
  await page.keyboard.press("k")
  await heading(page, original).waitFor()
  await page.keyboard.press("?")
  await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor()
  await page.keyboard.press("Escape")
  await page.keyboard.press("/")
  const search = page.getByRole("textbox", { name: "Search tickets" })
  assert.ok(await search.evaluate((el) => el === document.activeElement))
  await page.keyboard.type("#1041")
  await page.getByText("1–1 of 1").waitFor()
  await heading(page, second).waitFor()
  await page.waitForURL("**/aster/inbox/1041?q=%231041")
  await page.reload()
  await heading(page, second).waitFor()
  assert.equal(await search.inputValue(), "#1041")
  await search.fill("no matches here")
  await heading(page, "No matching tickets").waitFor()
  await button(page, "Clear search").click()
  await button(page, "Next page").click()
  await page.getByText("13–24 of 39").waitFor()
  await button(page, "Previous page").click()
  await heading(page, original).waitFor()
  await page.getByRole("link", { name: "Reports", exact: true }).click()
  await heading(page, "Workload").waitFor()
  await page
    .getByRole("link", { name: /^Urgent/ })
    .last()
    .click()
  await page.getByText("1–2 of 2").waitFor()
  await heading(page, second).waitFor()
  await button(page, "Customer details").click()
  await page.getByRole("link", { name: /daniel.*@/i }).waitFor()
})

void test("workspace ownership keeps drafts across navigation and reload, then clears on sign out", async (t) => {
  const open = await desk(t)
  const page = await open()
  const account = page.getByRole("combobox", { name: "Workspace" })
  await reply(page).fill("I checked the chart limit.")
  await page.getByText("Internal note", { exact: true }).click()
  const note = page.getByRole("textbox", { name: "Internal note" })
  assert.equal(await note.inputValue(), "")
  await note.fill("Finance deadline")
  await account.selectOption("fern")
  await heading(page, "Clients can book over my lunch break").waitFor()
  assert.equal(await reply(page).inputValue(), "")
  await account.selectOption("aster")
  await heading(page, original).waitFor()
  await page.reload()
  assert.equal(await note.inputValue(), "Finance deadline")
  await page.getByText("Reply", { exact: true }).click()
  assert.equal(await reply(page).inputValue(), "I checked the chart limit.")
  await button(page, "Sign out").click()
  await button(page, "Cancel").click()
  assert.equal(await reply(page).inputValue(), "I checked the chart limit.")
  await button(page, "Sign out").click()
  await button(page, "Discard and sign out").click()
  await page.getByRole("button", { name: /Alex Reed/ }).click()
  await page.getByText(/Viewer access/).waitFor()
  assert.equal(await button(page, "Edit ticket").count(), 0)
  assert.equal(await reply(page).count(), 0)
  await button(page, "Sign out").click()
  await page.getByRole("button", { name: /Maya Chen/ }).click()
  assert.equal(await reply(page).inputValue(), "")
})

void test("navigation on a phone opens one pane at a time and recovers from bad links", async (t) => {
  const open = await desk(t)
  const page = await open({ viewport: { width: 375, height: 812 }, path: "/aster/inbox/0" })
  await heading(page, "Unknown link").waitFor()
  await page.getByRole("link", { name: "Open inbox" }).click()
  await page.getByRole("link", { name: /#1042/ }).click()
  await heading(page, original).waitFor()
  assert.equal(await page.getByRole("region", { name: "Tickets", exact: true }).count(), 0)
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  await page.getByRole("link", { name: "Back to tickets" }).click()
  await page.keyboard.press("?")
  const shortcuts = page.getByRole("dialog", { name: "Keyboard shortcuts" })
  await shortcuts.waitFor()
  await page.keyboard.press("Escape")
  await shortcuts.waitFor({ state: "hidden" })
  await button(page, "Open navigation").click()
  const drawer = page.getByRole("dialog", { name: "Navigation" })
  await drawer.getByRole("link", { name: /^Closed/ }).click()
  await drawer.waitFor({ state: "hidden" })
  await heading(page, "Closed").waitFor()
  await page.goto("/aster/inbox/2")
  await page.getByText("Ticket #2 does not exist.").waitFor()
  await page.getByRole("link", { name: "Return to list" }).click()
  await page.getByRole("link", { name: /#1042/ }).waitFor()
})

void test("the modal validates its subject, restores focus and keeps the draft after rollback", async (t) => {
  const open = await desk(t)
  const page = await open()
  const edit = button(page, "Edit ticket")
  await edit.click()
  const modal = page.getByRole("dialog", { name: "Edit ticket #1042" })
  const subject = modal.getByRole("textbox", { name: "Subject" })
  const save = button(modal, "Save changes")
  await subject.fill(" ")
  await save.click()
  await modal.getByText("Enter a subject.").waitFor()
  assert.ok(await subject.evaluate((el) => el === document.activeElement))
  // The same rejection sends the user back again, once its message describes the field.
  await subject.evaluate((el) => {
    window.focused = []
    el.addEventListener("focus", () => {
      const message = document.getElementById(el.getAttribute("aria-describedby") ?? "")
      window.focused.push([el.getAttribute("aria-invalid"), message?.textContent, el.value])
    })
  })
  for (let attempt = 0; attempt < 2; attempt++) {
    await button(modal, "Cancel").focus()
    await save.click()
    await page.waitForFunction((count) => window.focused.length === count, attempt + 1)
  }
  assert.deepEqual(
    await page.evaluate(() => window.focused),
    [1, 2].map(() => ["true", "Enter a subject.", " "]),
  )
  await page.keyboard.press("Escape")
  await modal.waitFor({ state: "hidden" })
  assert.ok(await edit.evaluate((el) => el === document.activeElement))
  await edit.click()
  const release = Promise.withResolvers()
  await page.route("**/tickets/1042", async (route) => {
    if (route.request().method() !== "PATCH") return route.continue()
    await release.promise
    await route.fulfill({ status: 503, json: { code: "failure", message: "Try again later." } })
  })
  const title = "PDF export stalls at 80%"
  await subject.fill(title)
  await save.click()
  try {
    await heading(page, title).waitFor()
    await page.getByRole("link", { name: "#1042 " + title }).waitFor()
  } finally {
    release.resolve()
  }
  await modal.getByText("Try again later.").waitFor()
  await heading(page, original).waitFor()
  assert.equal(await subject.inputValue(), title)
  await page.unroute("**/tickets/1042")
  await save.click()
  await modal.waitFor({ state: "hidden" })
  await page.reload()
  await heading(page, title).waitFor()
})

void test("a second session changes open fields live without silently overwriting a draft", async (t) => {
  const open = await desk(t)
  const first = await open()
  const second = await open()
  await button(first, "Edit ticket").click()
  const subject = first.getByRole("textbox", { name: "Subject" })
  await subject.fill("Unpublished local edit")
  await button(second, "Edit ticket").click()
  const title = "New subject from another desk"
  await second.getByRole("textbox", { name: "Subject" }).fill(title)
  await button(second, "Save changes").click()
  await first.getByText("Latest: " + title).waitFor()
  assert.equal(await subject.inputValue(), "Unpublished local edit")
  await button(first, "Save changes").click()
  await button(first, "Use latest").click()
  assert.equal(await subject.inputValue(), title)
  await button(first, "Cancel").click()
  await first.getByRole("combobox", { name: "Status" }).selectOption("closed")
  await second.getByText(/Reopen this ticket to write/).waitFor()
  assert.equal(await reply(second).isEditable(), false)
})

void test("undo survives a reload, and the outbox sends offline work when the browser reconnects", async (t) => {
  const open = await desk(t)
  const page = await open()
  const message = "I attached your report."
  await button(page, "Send reply").click()
  await page.getByText("Write a message first.").waitFor()
  await reply(page).fill(message)
  await reply(page).press("Control+Enter")
  await page.getByRole("link", { name: /^Outbox\s*1/ }).click()
  await page.reload()
  await button(page, "Undo #1042").click()
  await page.getByText("Nothing waiting to send").waitFor()
  await page.getByRole("link", { name: /^Inbox/ }).click()
  assert.equal(await reply(page).inputValue(), message)
  await page.context().setOffline(true)
  await page.getByText(/Replies will wait/).waitFor()
  await button(page, "Send reply").click()
  await page.clock.fastForward(5100)
  await page.getByText(/Sends when you reconnect/).waitFor()
  await page.getByRole("link", { name: /^Outbox/ }).click()
  await page.getByRole("listitem", { name: "Message for #1042" }).getByText(message).waitFor()
  await page.context().setOffline(false)
  await page.getByText("Nothing waiting to send").waitFor()
  await page.getByRole("link", { name: /^Inbox/ }).click()
  await conversation(page).getByText(message).waitFor()
  assert.equal(await reply(page).inputValue(), "")
})

void test("resending an unconfirmed note after reload appends it exactly once", async (t) => {
  const open = await desk(t)
  const page = await open()
  await page.getByText("Internal note", { exact: true }).click()
  const note = "Ask engineering about the Operations export"
  await page.getByRole("textbox", { name: "Internal note" }).fill(note)
  await page.route(
    "**/1042/replies",
    async (route) => {
      const response = await route.fetch()
      assert.ok(response.ok())
      await route.abort()
    },
    { times: 1 },
  )
  await button(page, "Add note").click()
  await page.clock.fastForward(5100)
  await page.getByText(/It may already have arrived/).waitFor()
  await page.reload()
  await page.getByText(/It may already have arrived/).waitFor()
  await page.clock.fastForward(10100)
  await button(page, "Add note").waitFor()
  await page.reload()
  await conversation(page).getByText(note).waitFor()
  assert.equal(await conversation(page).getByRole("article").count(), 4)
})

void test("stale queued replies wait for an agent to check the latest ticket", async (t) => {
  const open = await desk(t)
  const first = await open()
  const other = await open()
  const text = "Thanks for your patience."
  await reply(first).fill(text)
  await button(first, "Send reply").click()
  await other.getByRole("combobox", { name: "Assignee" }).selectOption("Jon Bell")
  // The other desk must have committed before the held reply goes out.
  await first
    .getByRole("combobox", { name: "Assignee" })
    .getByRole("option", { name: "Jon Bell", selected: true })
    .waitFor({ state: "attached" })
  await first.clock.fastForward(5100)
  await first.getByText(/changed after you wrote/).waitFor()
  assert.equal(await conversation(first).getByText(text).count(), 0)
  await button(first, "Send anyway").click()
  await conversation(other).getByText(text).waitFor()
  await button(first, "Send reply").waitFor()
})

void test("a failed delivery can be retried from the outbox or discarded", async (t) => {
  const open = await desk(t)
  const page = await open()
  for (const action of ["Retry", "Discard"]) {
    await page.route(
      "**/1042/replies",
      (route) =>
        route.fulfill({
          status: 503,
          json: { code: "failure", message: "Delivery paused." },
        }),
      { times: 1 },
    )
    await reply(page).fill(action + " example")
    await button(page, "Send reply").click()
    await page.clock.fastForward(5100)
    await page.getByText(/Delivery paused/).waitFor()
    await page.getByRole("link", { name: /^Outbox/ }).click()
    await button(page, action + " #1042").click()
    await page.getByText("Nothing waiting to send").waitFor()
    await page.getByRole("link", { name: /^Inbox/ }).click()
    await conversation(page).getByText("Retry example").waitFor()
  }
  assert.equal(await conversation(page).getByText("Discard example").count(), 0)
})

void test("losing a session hides private data and preserves drafts for the same agent", async (t) => {
  const open = await desk(t)
  const page = await open()
  await reply(page).fill("Work before the interruption")
  await page.context().clearCookies()
  await button(page, "Refresh tickets").click()
  await heading(page, "Sign in to Relay").waitFor()
  assert.equal(await conversation(page).count(), 0)
  await page.getByRole("button", { name: /Maya Chen/ }).click()
  assert.equal(await reply(page).inputValue(), "Work before the interruption")
})

void test("a failed refresh leaves an open conversation available while the list retries", async (t) => {
  const open = await desk(t)
  const page = await open()
  await reply(page).fill("In progress")
  await page.route(
    "**/aster/tickets?*",
    (route) => route.fulfill({ status: 200, json: { total: "invalid", items: [] } }),
    { times: 1 },
  )
  await button(page, "Refresh tickets").click()
  await page.getByText("Unexpected response from the desk.").waitFor()
  assert.equal(await reply(page).inputValue(), "In progress")
  await button(page, "Retry").click()
  await page.getByRole("alert").waitFor({ state: "hidden" })
  await page.getByText("1–12 of 39").waitFor()
})

void test("a new top result cannot pull an agent out of an open conversation", async (t) => {
  const open = await desk(t)
  const first = await open()
  const other = await open({ path: "/aster/inbox/1041" })
  await reply(first).fill("Still working on the export")
  await first.getByRole("link", { name: /^Inbox/ }).click()
  await first.waitForURL("**/aster/inbox/1042")
  await other.getByRole("combobox", { name: "Priority" }).selectOption("low")
  const rows = first.getByRole("region", { name: "Tickets", exact: true })
  await rows
    .getByRole("link")
    .first()
    .and(first.getByRole("link", { name: "#1041 " + second }))
    .waitFor()
  await heading(first, original).waitFor()
  assert.equal(await reply(first).inputValue(), "Still working on the export")
})

void test("search keeps the previous page and conversation visible until a matching page is ready", async (t) => {
  const open = await desk(t)
  const page = await open()
  await heading(page, original).waitFor()
  const results = Promise.withResolvers()
  const detail = Promise.withResolvers()
  const table = "**/aster/tickets?*q=table*"
  await page.route(table, async (route) => {
    await results.promise
    await route.continue()
  })
  await page.route("**/aster/tickets/1031", async (route) => {
    await detail.promise
    await route.continue()
  })
  const search = page.getByRole("textbox", { name: "Search tickets" })
  try {
    const request = page.waitForRequest(table)
    await search.pressSequentially("table")
    await request
    assert.equal(await search.inputValue(), "table")
    assert.ok(
      await heading(page, original).isVisible(),
      "lost the previous conversation while searching",
    )
    assert.ok(
      await page.getByText("1–12 of 39").isVisible(),
      "lost the previous page while searching",
    )
    results.resolve()
    await page.getByText("1–2 of 2").waitFor()
    await heading(page, "Revenue total differs from the detail table").waitFor()
    assert.ok(await search.evaluate((el) => el === document.activeElement))
    await page.waitForURL("**/aster/inbox/1031?q=table")
  } finally {
    results.resolve()
    detail.resolve()
  }
})

void test("replacing a search cancels its request and keeps a failed replacement retryable", async (t) => {
  const open = await desk(t)
  const page = await open()
  await reply(page).fill("Still working on this")
  const search = page.getByRole("textbox", { name: "Search tickets" })
  const table = "**/aster/tickets?*q=table*"
  const release = await hold(page, table)
  await page.route(
    "**/aster/tickets?*q=%231041*",
    (route) =>
      route.fulfill({ status: 503, json: { code: "failure", message: "Search unavailable." } }),
    { times: 1 },
  )
  try {
    const request = page.waitForRequest(table)
    await search.fill("table")
    await search.press("Enter")
    await request
    const dropped = abandoned(page, "q=table")
    await search.fill("#1041")
    await search.press("Enter")
    await page.getByText("Search unavailable.").waitFor()
    await dropped
    assert.equal(await search.inputValue(), "#1041")
    assert.equal(await reply(page).inputValue(), "Still working on this")
    await button(page, "Retry").click()
    await heading(page, second).waitFor()
    await page.waitForURL("**/aster/inbox/1041?q=%231041")
  } finally {
    release()
  }
})

void test("an uncached page waits offline without reporting a fictional range", async (t) => {
  const open = await desk(t)
  const page = await open()
  await heading(page, original).waitFor()
  await page.context().setOffline(true)
  await page.getByText(/Replies will wait/).waitFor()
  await button(page, "Next page").click()
  await page.waitForURL("**/aster/inbox?page=2")
  assert.equal(await page.getByText("0–12 of 0").count(), 0)
  await page.getByText("Reconnect to load these tickets.").waitFor()
  await page.context().setOffline(false)
  await page.getByText("13–24 of 39").waitFor()
})

void test("search waits for a 100 ms pause and asks once for the finished text", async (t) => {
  const open = await desk(t)
  const page = await open()
  await reply(page).waitFor()
  const asked = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.searchParams.get("q")) asked.push(url.searchParams.get("q"))
  })
  const search = page.getByRole("textbox", { name: "Search tickets" })
  await page.clock.pauseAt(Date.now() + 60_000)
  await search.fill("tab")
  await page.clock.runFor(99)
  await search.fill("table")
  await page.clock.runFor(99)
  // A round trip through the page flushes any request that had already started.
  await page.evaluate(() => fetch("/api/session"))
  assert.deepEqual(asked, [])
  await page.clock.runFor(1)
  await page.getByText("1–2 of 2").waitFor()
  assert.deepEqual(asked, ["table"])
})

void test("a selected ticket is named at once, and earlier selections cannot fill it", async (t) => {
  const open = await desk(t)
  const page = await open()
  await conversation(page)
    .getByText(/Sales exported fine/)
    .waitFor()
  const releaseSecond = await hold(page, "**/aster/tickets/1041")
  const releaseThird = await hold(page, "**/aster/tickets/1040")
  await page.keyboard.press("j")
  await heading(page, second).waitFor()
  await opening(page).waitFor()
  assert.equal(await heading(page, original).count(), 0)
  assert.equal(await conversation(page).count(), 0)
  assert.equal(await reply(page).count(), 0)

  const dropped = abandoned(page, "/tickets/1041")
  await page.keyboard.press("j")
  await heading(page, third).waitFor()
  await dropped
  releaseThird()
  await conversation(page)
    .getByText(/overnight orders/)
    .waitFor()
  await reply(page).fill("About the refresh time")
  releaseSecond()
  await reply(page).blur()
  await page.keyboard.press("k")
  await conversation(page)
    .getByText(/charged \$480 twice/)
    .waitFor()
  assert.equal(
    await conversation(page)
      .getByText(/overnight orders/)
      .count(),
    0,
  )
  assert.equal(await reply(page).inputValue(), "")
  await page.keyboard.press("j")
  await heading(page, third).waitFor()
  assert.equal(await reply(page).inputValue(), "About the refresh time")
})

void test("a search opens its list before the conversation, and a newer search wins", async (t) => {
  const open = await desk(t)
  const page = await open()
  await reply(page).waitFor()
  const releaseDetail = await hold(page, "**/aster/tickets/1031")
  const search = page.getByRole("textbox", { name: "Search tickets" })
  await search.fill("table")
  await page.getByText("1–2 of 2").waitFor()
  await heading(page, "Revenue total differs from the detail table").waitFor()
  await opening(page).waitFor()
  assert.equal(await conversation(page).count(), 0)

  const dropped = abandoned(page, "/tickets/1031")
  await search.fill("#1041")
  await conversation(page)
    .getByText(/charged \$480 twice/)
    .waitFor()
  await dropped
  releaseDetail()
  await page.getByText("1–1 of 1").waitFor()
  await heading(page, second).waitFor()
  await page.waitForURL("**/aster/inbox/1041?q=%231041")
})

void test("leaving a loading page returns to the draft, and its conversation loads on its own", async (t) => {
  const open = await desk(t)
  const page = await open()
  await reply(page).fill("Half a thought")
  const releasePage = await hold(page, "**/aster/tickets?*page=2*")
  const dropped = abandoned(page, "page=2")
  await button(page, "Next page").click()
  await page.getByText("Updating tickets…").waitFor()
  const previous = page.getByRole("link", { name: "#1042 " + original })
  assert.ok(await previous.isVisible())
  assert.equal(await previous.getAttribute("aria-current"), null)
  assert.equal(await previous.getAttribute("href"), "/aster/inbox/1042")
  assert.equal(await page.getByText(/of 39$/).count(), 0)
  await page.waitForURL("**/aster/inbox?page=2")
  await opening(page).waitFor()
  assert.equal(await heading(page, original).count(), 0)
  await button(page, "Previous page").click()
  await heading(page, original).waitFor()
  await dropped
  assert.equal(await reply(page).inputValue(), "Half a thought")

  const releaseDetail = await hold(page, /\/aster\/tickets\/\d+$/)
  releasePage()
  await button(page, "Next page").click()
  await page.getByText("13–24 of 39").waitFor()
  const row = page.getByRole("region", { name: "Tickets", exact: true }).locator("[aria-current]")
  const name = await row.getAttribute("aria-label")
  await heading(page, name.replace(/^#\d+ /, "")).waitFor()
  await opening(page).waitFor()
  releaseDetail()
  await conversation(page).getByRole("article").first().waitFor()
  assert.equal(await reply(page).inputValue(), "")
})

void test("a shared conversation opens while its list is slow, then while it fails", async (t) => {
  const open = await desk(t)
  const page = await open()
  await reply(page).waitFor()
  const release = Promise.withResolvers()
  await page.route(
    "**/aster/tickets?*",
    async (route) => {
      await release.promise
      await route.fulfill({ status: 503, json: { code: "failure", message: "List paused." } })
    },
    { times: 1 },
  )
  await page.goto("/aster/inbox/1041")
  await conversation(page)
    .getByText(/charged \$480 twice/)
    .waitFor()
  await page.getByText("Loading tickets…").waitFor()
  await reply(page).fill("The refund is on its way")
  release.resolve()
  await page.getByText("List paused.").waitFor()
  assert.equal(await reply(page).inputValue(), "The refund is on its way")
  await button(page, "Retry").click()
  await page.getByText("1–12 of 39").waitFor()
  await heading(page, second).waitFor()
  assert.equal(await reply(page).inputValue(), "The refund is on its way")
})

void test("a ticket sent without its history can be retried from the open pane", async (t) => {
  const open = await desk(t)
  const page = await open()
  await reply(page).waitFor()
  await page.route(
    "**/aster/tickets/1041",
    async (route) => {
      const response = await route.fetch()
      const { messages: _, ...ticket } = await response.json()
      await route.fulfill({ response, json: ticket })
    },
    { times: 1 },
  )
  await page.keyboard.press("j")
  const problem = page.getByRole("alert")
  await problem.getByText("Unexpected response from the desk.").waitFor()
  await heading(page, second).waitFor()
  assert.equal(await conversation(page).count(), 0)
  await button(problem, "Retry").click()
  await conversation(page)
    .getByText(/charged \$480 twice/)
    .waitFor()
  assert.equal(await problem.count(), 0)
})

void test("a phone can leave a slow conversation without being pulled back", async (t) => {
  const open = await desk(t)
  const page = await open({ viewport: { width: 375, height: 812 }, path: "/aster/inbox" })
  const release = await hold(page, "**/aster/tickets/1041")
  const row = page.getByRole("link", { name: /#1041/ })
  await row.click()
  await heading(page, second).waitFor()
  await opening(page).waitFor()
  const dropped = abandoned(page, "/tickets/1041")
  await page.getByRole("link", { name: "Back to tickets" }).click()
  await row.waitFor()
  await dropped
  release()
  await page.waitForURL("**/aster/inbox")
  await row.click()
  await conversation(page)
    .getByText(/charged \$480 twice/)
    .waitFor()
})

void test("offline, a new ticket shows its name and a visited one shows its messages", async (t) => {
  const open = await desk(t)
  const page = await open()
  await conversation(page)
    .getByText(/Sales exported fine/)
    .waitFor()
  await page.context().setOffline(true)
  await page.getByText(/Replies will wait/).waitFor()
  await page.keyboard.press("j")
  await heading(page, second).waitFor()
  await page.getByText("Reconnect to open this conversation.").waitFor()
  assert.equal(await conversation(page).count(), 0)
  await page.keyboard.press("k")
  await conversation(page)
    .getByText(/Sales exported fine/)
    .waitFor()
  await page.keyboard.press("j")
  await page.getByText("Reconnect to open this conversation.").waitFor()
  await page.context().setOffline(false)
  await conversation(page)
    .getByText(/charged \$480 twice/)
    .waitFor()
})

void test("a colleague's reply can reach the list before the open conversation", async (t) => {
  const open = await desk(t)
  const page = await open()
  const other = await open()
  await reply(page).fill("Still checking")
  await reply(other).fill("Operations is attached.")
  const release = await hold(page, "**/aster/tickets/1042")
  await button(other, "Send reply").click()
  await other.clock.fastForward(5100)
  const row = page.getByRole("link", { name: "#1042 " + original })
  await row.getByText("Operations is attached.").waitFor()
  assert.equal(await conversation(page).getByRole("article").count(), 3)
  assert.equal(await reply(page).inputValue(), "Still checking")
  release()
  await conversation(page).getByText("Operations is attached.").waitFor()
  assert.equal(await conversation(page).getByRole("article").count(), 4)
  assert.equal(await reply(page).inputValue(), "Still checking")
})

void test("a busy workspace sends rows without histories and opens the last ticket reached", async (t) => {
  const open = await desk(t, busyWorkspace({ copies: 10, history: 60 }))
  const page = await open()
  await conversation(page)
    .getByText(/^Update 60 of 60 on #9000/)
    .waitFor()
  const loaded = page.waitForResponse("**/aster/tickets?*page=2*")
  await button(page, "Next page").click()
  const body = await (await loaded).text()
  assert.match(body, /Update 60 of 60/)
  assert.doesNotMatch(body, /Update 59 of 60/)
  await conversation(page).waitFor()
  const rows = page.getByRole("region", { name: "Tickets", exact: true }).locator(".row")
  const name = await rows.nth(11).getAttribute("aria-label")
  for (let index = 0; index < 11; index++) await page.keyboard.press("j")
  const [, id, subject] = /^#(\d+) (.*)$/.exec(name)
  await heading(page, subject).waitFor()
  await conversation(page)
    .getByText(new RegExp(`^Update 1 of 60 on #${id}`))
    .waitFor()
  assert.equal(await conversation(page).getByRole("article").count(), 60)
})

void test("a different view never shows the last view's rows while waiting", async (t) => {
  const open = await desk(t)
  const page = await open()
  await reply(page).waitFor()
  const release = await hold(page, "**/aster/tickets?*filter=closed*")
  try {
    await page.getByRole("link", { name: /^Closed/ }).click()
    await heading(page, "Closed").waitFor()
    await page.getByText("Loading tickets…").waitFor()
    assert.equal(await page.getByRole("link", { name: "#1042 " + original }).count(), 0)
  } finally {
    release()
  }
  await page.getByText("1–9 of 9").waitFor()
})
