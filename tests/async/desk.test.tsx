// @vitest-environment happy-dom
/** @jsxImportSource @understudy-build/fsm/dom */
import { fireEvent, within } from "@testing-library/dom"
import { mount } from "@understudy-build/fsm/dom"
import { HttpResponse } from "msw/http"
import { afterEach, expect, it, vi } from "vitest"

import { endpoint, network, type Call } from "../network/server.js"
import {
  address,
  cache,
  desk,
  location,
  modes,
  type Api,
  type Mode,
  type Page,
  type Route,
  type Ticket,
} from "./desk.js"

network()
const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
})

async function get<T>(path: string, signal: AbortSignal) {
  const response = await fetch(path, { signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return (await response.json()) as T
}
const api: Api = {
  list: ({ q, page }) => ({
    queryKey: ["list", q, page],
    queryFn: ({ signal }) => get<Page>(`/tickets?q=${q}&page=${page}`, signal),
  }),
  ticket: (id) => ({
    queryKey: ["ticket", id],
    queryFn: ({ signal }) => get<Ticket>(`/tickets/${id}`, signal),
  }),
}

const home: Route = { q: "", page: 1, id: 1 }
const ticket = (id: number): Ticket => ({ id, subject: `Ticket ${id}`, text: `Message ${id}` })
const answer = {
  page: (call: Call, ids: number[]) =>
    call.reply(
      HttpResponse.json({ items: ids.map((id) => ({ id, subject: `Ticket ${id}` })), total: 6 }),
    ),
  ticket: (call: Call, id: number) => call.reply(HttpResponse.json(ticket(id))),
  fail: (call: Call) => call.reply(new HttpResponse(null, { status: 503 })),
}

/** A desk showing tickets 1 and 2 with conversation 1 open. Later requests wait for the test. */
async function open(mode: Mode) {
  const lists = endpoint("get", "*/tickets")
  const details = endpoint("get", "*/tickets/:id")
  const client = cache()
  const route = location(home)
  const View = desk({ client, api, route, mode })
  const root = document.body.appendChild(document.createElement("main"))
  const close = mount(root, () => <View />)
  stops.push(() => {
    close()
    client.clear()
    root.remove()
  })
  const ui = within(root)
  const region = (name: string) => within(ui.getByRole("region", { name }))
  const screen = {
    route,
    lists,
    details,
    close,
    /** Resolves once the cache holds a response, even when the screen does not show it yet. */
    cached: (key: unknown[]) => vi.waitFor(() => expect(client.getQueryData(key)).toBeDefined()),
    ui,
    at: () => ui.getByRole("status", { name: "Address" }).textContent,
    rows: () =>
      region("Tickets")
        .queryAllByRole("listitem")
        .map((row) => row.textContent),
    subject: () => region("Conversation").queryByRole("heading")?.textContent,
    reply: () => region("Conversation").queryByRole("button", { name: /^Reply/ })?.textContent,
    click: (name: string) => fireEvent.click(ui.getByRole("button", { name })),
    search: (value: string) => fireEvent.input(ui.getByRole("searchbox"), { target: { value } }),
  }
  answer.page(await lists.call(0), [1, 2])
  answer.ticket(await details.call(0), 1)
  await vi.waitFor(() => {
    expect(screen.rows()).toEqual(["Ticket 1", "Ticket 2"])
    expect(screen.reply()).toBe("Reply to #1")
  })
  return screen
}
const aborted = (call: Call) => expect.poll(() => call.signal.aborted).toBe(true)
const old = ["Ticket 1", "Ticket 2"]

it.each([
  { mode: "plain", rows: [], at: "/1?q=refund&page=1" },
  { mode: "kept", rows: old, at: "/1?q=refund&page=1" },
  { mode: "held", rows: old, at: "/1?q=&page=1" },
] as const)("$mode: a slow search keeps the conversation usable", async ({ mode, rows, at }) => {
  const screen = await open(mode)
  screen.search("refund")
  const call = await screen.lists.call(1)
  expect(call.url.searchParams.get("q")).toBe("refund")
  expect(screen.ui.getByRole<HTMLInputElement>("searchbox").value).toBe("refund")
  expect(screen.rows()).toEqual(rows)
  expect(screen.at()).toBe(at)
  expect(screen.reply()).toBe("Reply to #1")
  answer.page(call, [3])
  await expect.poll(screen.rows).toEqual(["Ticket 3"])
  expect(screen.at()).toBe("/1?q=refund&page=1")
  expect([screen.lists.calls.length, screen.details.calls.length]).toEqual([2, 1])
})

it.each(["kept", "held"] as const)(
  "%s: two quick Next presses land on page 3 and drop page 2",
  async (mode) => {
    const screen = await open(mode)
    screen.click("Next page")
    const second = await screen.lists.call(1)
    screen.click("Next page")
    const third = await screen.lists.call(2)
    await aborted(second)
    answer.page(third, [5, 6])
    answer.page(second, [3, 4])
    await expect.poll(screen.rows).toEqual(["Ticket 5", "Ticket 6"])
    expect(screen.at()).toBe("/1?q=&page=3")
  },
)

it("plain: Next is unavailable until the page arrives, because the total went with the rows", async () => {
  const screen = await open("plain")
  screen.click("Next page")
  const next = () => screen.ui.getByRole<HTMLButtonElement>("button", { name: "Next page" })
  expect(next().disabled).toBe(true)
  answer.page(await screen.lists.call(1), [3, 4])
  await expect.poll(() => next().disabled).toBe(false)
})

it.each([
  { mode: "plain", subject: "Ticket 2", reply: undefined },
  { mode: "kept", subject: "Ticket 2", reply: undefined },
  { mode: "held", subject: "Ticket 1", reply: "Reply to #1" },
] as const)(
  "$mode: a slow conversation never offers a reply to the wrong ticket",
  async ({ mode, subject, reply }) => {
    const screen = await open(mode)
    screen.click("Ticket 2")
    const call = await screen.details.call(1)
    expect(screen.subject()).toBe(subject)
    expect(screen.reply()).toBe(reply)
    expect(screen.rows()).toEqual(old)
    answer.ticket(call, 2)
    await expect.poll(screen.reply).toBe("Reply to #2")
    expect(screen.subject()).toBe("Ticket 2")
    expect(screen.lists.calls).toHaveLength(1)
  },
)

it.each(["list", "detail"] as const)(
  "a route change with a slow %s: kept shows each part on arrival, held waits for both",
  async (slow) => {
    for (const mode of ["kept", "held"] as const) {
      const screen = await open(mode)
      screen.click("Open escalation")
      const list = await screen.lists.call(1)
      const detail = await screen.details.call(1)
      const parts = () => [screen.rows(), screen.reply()]
      if (slow === "list") answer.ticket(detail, 7)
      else answer.page(list, [7])
      if (mode === "kept")
        await expect
          .poll(parts)
          .toEqual(slow === "list" ? [old, "Reply to #7"] : [["Ticket 7"], undefined])
      else {
        await screen.cached(slow === "list" ? ["ticket", 7] : ["list", "urgent", 1])
        expect(parts()).toEqual([old, "Reply to #1"])
        expect(screen.at()).toBe(address(home))
      }
      if (slow === "list") answer.page(list, [7])
      else answer.ticket(detail, 7)
      await expect.poll(parts).toEqual([["Ticket 7"], "Reply to #7"])
      expect(screen.at()).toBe("/7?q=urgent&page=1")
      screen.close()
    }
  },
)

it.each(["plain", "kept"] as const)(
  "%s: a failed list replaces the rows at the new address and leaves the conversation",
  async (mode) => {
    const screen = await open(mode)
    screen.search("refund")
    answer.fail(await screen.lists.call(1))
    expect((await screen.ui.findByRole("alert")).textContent).toContain("HTTP 503")
    expect(screen.rows()).toEqual([])
    expect(screen.at()).toBe("/1?q=refund&page=1")
    expect(screen.reply()).toBe("Reply to #1")
    screen.click("Retry tickets")
    answer.page(await screen.lists.call(2), [3])
    await expect.poll(screen.rows).toEqual(["Ticket 3"])
    expect(screen.ui.queryByRole("alert")).toBeNull()
  },
)

it("held: one failed half keeps the whole old page, and Retry reuses the half that loaded", async () => {
  const screen = await open("held")
  screen.click("Open escalation")
  answer.page(await screen.lists.call(1), [7])
  await screen.cached(["list", "urgent", 1])
  answer.fail(await screen.details.call(1))
  expect((await screen.ui.findByRole("alert")).textContent).toContain("HTTP 503")
  expect([screen.rows(), screen.reply(), screen.at()]).toEqual([old, "Reply to #1", address(home)])
  screen.click("Retry")
  answer.ticket(await screen.details.call(2), 7)
  await expect.poll(screen.reply).toBe("Reply to #7")
  expect(screen.rows()).toEqual(["Ticket 7"])
  expect(screen.lists.calls).toHaveLength(2)
})

it("kept: a failed conversation leaves the new list on screen", async () => {
  const screen = await open("kept")
  screen.click("Open escalation")
  answer.fail(await screen.details.call(1))
  answer.page(await screen.lists.call(1), [7])
  await expect.poll(screen.rows).toEqual(["Ticket 7"])
  expect(await screen.ui.findByRole("button", { name: "Retry conversation" })).toBeTruthy()
  expect(screen.reply()).toBeUndefined()
})

it.each(modes)("%s: going back aborts both requests and restores the old page", async (mode) => {
  const screen = await open(mode)
  screen.click("Open escalation")
  const calls = [await screen.lists.call(1), await screen.details.call(1)]
  if (mode === "held") screen.click("Cancel")
  else screen.route.go(home)
  await Promise.all(calls.map(aborted))
  expect([screen.rows(), screen.reply(), screen.at()]).toEqual([old, "Reply to #1", address(home)])
  expect([screen.lists.calls.length, screen.details.calls.length]).toEqual([2, 2])
})

it("held: browser navigation beats a pending visit but still needs per-region loading", async () => {
  const screen = await open("held")
  screen.click("Open escalation")
  const calls = [await screen.lists.call(1), await screen.details.call(1)]
  screen.route.go({ ...home, id: 2 })
  await Promise.all(calls.map(aborted))
  expect(screen.at()).toBe("/2?q=&page=1")
  expect(screen.ui.getByText("Opening conversation…")).toBeTruthy()
  answer.ticket(await screen.details.call(2), 2)
  await expect.poll(screen.reply).toBe("Reply to #2")
  expect(screen.at()).toBe("/2?q=&page=1")
})

it.each([
  { mode: "kept", requests: 2 },
  { mode: "held", requests: 3 },
] as const)(
  "$mode: choosing a conversation while a page loads sends $requests list requests",
  async ({ mode, requests }) => {
    const screen = await open(mode)
    screen.click("Next page")
    await screen.lists.call(1)
    screen.click("Ticket 2")
    answer.ticket(await screen.details.call(1), 2)
    answer.page(await screen.lists.call(requests - 1), [3, 4])
    await expect.poll(screen.rows).toEqual(["Ticket 3", "Ticket 4"])
    await expect.poll(screen.reply).toBe("Reply to #2")
    expect(screen.lists.calls).toHaveLength(requests)
  },
)

it.each(modes)("%s: closing the desk aborts its requests and never navigates", async (mode) => {
  const screen = await open(mode)
  screen.click("Open escalation")
  const list = await screen.lists.call(1)
  const detail = await screen.details.call(1)
  const before = screen.route.get()
  screen.close()
  await Promise.all([aborted(list), aborted(detail)])
  answer.page(list, [7])
  answer.ticket(detail, 7)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(screen.route.get()).toBe(before)
})

it("runs the demo: one pagination click, three different screens", async () => {
  vi.useFakeTimers()
  try {
    const { close } = await import("./demo.js")
    stops.push(close)
    await vi.advanceTimersByTimeAsync(1500)
    const visible = () =>
      modes.map((mode) => {
        const desk = within(within(document.body).getByRole("region", { name: mode }))
        return desk.queryAllByRole("listitem").map((row) => row.textContent)
      })
    const first = ["Refund", "Invoice"]
    expect(visible()).toEqual([first, first, first])
    for (const next of within(document.body).getAllByRole("button", { name: "Next page" }))
      fireEvent.click(next)
    await vi.advanceTimersByTimeAsync(600)
    expect(visible()).toEqual([[], first, first])
    await vi.advanceTimersByTimeAsync(900)
    const second = ["Login", "Export"]
    expect(visible()).toEqual([second, second, second])
  } finally {
    vi.useRealTimers()
  }
})
