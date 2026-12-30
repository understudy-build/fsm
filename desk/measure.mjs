import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { openStore } from "./server/store.ts"

// Keep the first page in the same order as the demo. Older cases increase
// the cost of filtering and sorting without changing the route under test.
function fillInbox(directory) {
  const store = openStore(directory)
  const { tickets, sessions } = store.read()
  const total = 10_000
  const aster = Array.from({ length: total }, (_, index) => {
    const ticket = tickets.aster[index % tickets.aster.length]
    const id = total - index
    const updated = ticket.updated - Math.floor(index / tickets.aster.length) * 7 * 86400000
    const length = index < tickets.aster.length ? 80 : ticket.messages.length
    const messages = Array.from({ length }, (_, position) => ({
      ...ticket.messages[position % ticket.messages.length],
      id: `${id}-${position + 1}`,
      at: updated - (length - 1 - position) * 60000,
    }))
    return { ...ticket, id, updated, messages }
  })
  store.write({ tickets: { ...tickets, aster }, sessions })
}

// Run the same HTTP service in a fresh process, isolated from Playwright's own heap.
async function server(directory) {
  const { relay } = await import("./serve.ts")
  const app = relay(directory)
  const baseURL = await app.listen()
  process.on("message", () => process.send(process.memoryUsage.rss()))
  process.once("disconnect", () => void app.close())
  process.send(baseURL)
}

function recordPaints(selections) {
  let start = 0
  window.paints = []
  window.messages = []
  window.emptyFrames = 0
  function checkConversation() {
    if (!document.querySelector("h1")) window.emptyFrames++
    if (window.messages.length <= selections) requestAnimationFrame(checkConversation)
  }
  document.addEventListener(
    "keydown",
    (event) => {
      if (!start) requestAnimationFrame(checkConversation)
      start = event.timeStamp
    },
    true,
  )
  // The list can supply a heading before the first message arrives.
  new MutationObserver(() => {
    const heading = document.querySelector("h1")
    if (heading && !heading.hasAttribute("elementtiming"))
      heading.setAttribute("elementtiming", "subject")
    const body = document.querySelector('[aria-label="Conversation"] article p')
    if (body && !body.hasAttribute("elementtiming")) body.setAttribute("elementtiming", "message")
  }).observe(document, { subtree: true, childList: true })
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (!entry.element || entry.renderTime <= 0) continue
      if (entry.identifier === "subject")
        window.paints.push({ title: entry.element.textContent, ms: entry.renderTime - start })
      if (entry.identifier === "message") window.messages.push(entry.renderTime - start)
    }
  }).observe({ type: "element", buffered: true })
}

async function sample(browser, large) {
  const directory = await mkdtemp(join(tmpdir(), "relay-measure-"))
  if (large) fillInbox(directory)
  const start = performance.now()
  const child = fork(import.meta.filename, [directory])
  const finished = once(child, "exit")
  const listening = Promise.race([once(child, "message"), finished]).then(([url]) => ({
    url,
    ms: performance.now() - start,
  }))
  const context = await browser.newContext()
  try {
    const { url: baseURL, ms: listen } = await listening
    assert.equal(typeof baseURL, "string")
    const response = await context.request.post(baseURL + "/api/session", { data: { as: "maya" } })
    assert.ok(response.ok())
    const page = await context.newPage()
    const cdp = await context.newCDPSession(page)
    if (large) {
      await cdp.send("Network.enable")
      await cdp.send("Network.emulateNetworkConditionsByRule", {
        offline: false,
        matchedNetworkConditions: [
          {
            urlPattern: baseURL + "/api/aster/tickets*",
            latency: 80,
            downloadThroughput: -1,
            uploadThroughput: -1,
          },
        ],
      })
    }
    page.setDefaultTimeout(5000)
    const distance = 6
    await page.addInitScript(recordPaints, distance * 2)
    await page.goto(baseURL)
    const painted = (n) =>
      page.waitForFunction(
        (count) => window.paints.length === count && window.messages.length === count,
        n,
      )
    await painted(1)
    // Visit six unseen conversations then return to them in the same browser tab.
    for (let index = 0; index < distance * 2; index++) {
      await page.keyboard.press(index < distance ? "j" : "k")
      await painted(index + 2)
    }
    const { paints, messages } = await page.evaluate(() => ({
      paints: window.paints,
      messages: window.messages,
    }))
    assert.equal(new Set(paints.map((e) => e.title)).size, distance + 1)
    assert.equal(paints[0].title, paints.at(-1).title)
    for (const { ms } of paints) assert.ok(ms >= 0)
    for (const ms of messages) assert.ok(ms >= 0)
    const inbox = await page.evaluate(() => {
      const request = performance
        .getEntriesByType("resource")
        .find((entry) => entry.name.includes("/api/aster/tickets?"))
      return {
        inboxBytes: request.decodedBodySize,
        inboxMs: request.duration,
        emptyFrames: window.emptyFrames,
      }
    })
    assert.ok(inbox.inboxBytes > 0)
    if (large) assert.equal(await page.getByRole("article").count(), 80)
    await cdp.send("HeapProfiler.collectGarbage")
    const heap = await cdp.send("Runtime.getHeapUsage")
    const memory = once(child, "message")
    child.send("memory")
    const [rss] = await memory
    return {
      listen,
      first: paints[0].ms,
      firstMessage: messages[0],
      firstVisit: paints.slice(1, distance + 1).map((e) => e.ms),
      firstVisitMessage: messages.slice(1, distance + 1),
      revisit: paints.slice(distance + 1).map((e) => e.ms),
      revisitMessage: messages.slice(distance + 1),
      ...inbox,
      rss: rss / 1048576,
      heap: heap.usedSize / 1048576,
    }
  } finally {
    await context.close()
    if (child.connected) child.disconnect()
    await finished
    await rm(directory, { recursive: true })
  }
}

async function run() {
  const { chromium } = await import("playwright")
  const browser = await chromium.launch()
  try {
    const large = process.argv.includes("--large")
    const runs = []
    for (let i = 0; i < 5; i++) runs.push(await sample(browser, large))
    const result = {}
    for (const key of Object.keys(runs[0])) {
      const values = runs.flatMap((run) => run[key]).sort((a, b) => a - b)
      const median =
        (values[Math.floor(values.length / 2)] + values[Math.floor((values.length - 1) / 2)]) / 2
      result[key] = {
        n: values.length,
        median: +median.toFixed(2),
        min: +values[0].toFixed(2),
        max: +values.at(-1).toFixed(2),
      }
    }
    console.log(
      "Node",
      process.version,
      process.platform,
      process.arch,
      "Chromium",
      browser.version(),
    )
    if (large)
      console.log(
        "10,000 tickets, 80 messages per selected ticket, 80 ms latency on ticket requests.",
      )
    console.log(
      "Durations in ms. First inbox response in bytes. Node RSS and renderer JS heap in MiB.",
    )
    console.table(result)
  } finally {
    await browser.close()
  }
}
if (process.send) await server(process.argv[2])
else await run()
