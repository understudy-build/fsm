import assert from "node:assert/strict"
import { resolve } from "node:path"
import { gzipSync } from "node:zlib"

import { chromium } from "playwright"
import { build } from "vite"

import { application } from "../dist/compiler/graph.js"
import { lower } from "../dist/compiler/lower.js"

const entry = resolve("benchmarks/dom.tsx")

async function bundle(optimize) {
  const start = performance.now()
  const analysis = application(process.cwd())
  try {
    const [
      {
        output: [chunk],
      },
    ] = await build({
      configFile: false,
      logLevel: "silent",
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [
        {
          name: "native-benchmark",
          enforce: "pre",
          transform(code, file) {
            if (file !== entry) return
            analysis.entry(file)
            assert.deepEqual(analysis.screens.get(file).issues, [])
            const result = lower(code, { ...analysis.plan(file), optimize })
            for (const helper of ["aggregate", "edit", "patch"])
              assert.equal(result.includes(helper + " as "), optimize, helper)
            return result
          },
        },
      ],
      build: { lib: { entry, name: "bench", formats: ["iife"] }, write: false },
    })
    return { code: chunk.code, build: performance.now() - start, gzip: gzipSync(chunk.code).length }
  } finally {
    analysis.close()
  }
}

// Time synchronous work in the page, outside Playwright protocol round trips.
async function exercise({ name, size, edits, batches }) {
  const notes = name === "fieldnotes"
  const requests = []
  function persist(_, { signal }) {
    const request = Promise.withResolvers()
    requests.push({ ...request, signal })
    return request.promise
  }
  const start = performance.now()
  const close = window.bench[name](size, persist)
  const mount = performance.now() - start
  const lines = Array.from(document.querySelectorAll("li"))
  const first = lines[0].querySelector("button")
  const [all, reverse] = document.querySelectorAll("main > button")
  const field = document.querySelector("input")
  const output = document.querySelector("output")
  const save = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Save")
  function verifyTask(label, count) {
    if (!save.isConnected || save.textContent !== label || save.disabled !== (label === "Saving…"))
      throw new Error("Expected the same save control in state " + label)
    if (requests.length !== count) throw new Error("Expected " + count + " saves")
    if (save.disabled && requests.at(-1).signal.aborted) throw new Error("Interrupted a live save")
  }
  verifyTask("Save", 0)
  save.click()
  verifyTask("Saving…", 1)
  save.click()
  verifyTask("Saving…", 1)
  if (notes) {
    field.focus()
    field.value = "Field notes"
    field.dispatchEvent(new Event("input", { bubbles: true }))
    field.setSelectionRange(2, 7, "backward")
  }
  function verify(sparse, dense) {
    let total = 0
    const rows = document.querySelectorAll("li")
    if (rows.length !== size) throw new Error("Missing rows")
    for (let id = 0; id < size; id++) {
      const row = rows[id]
      if (row !== lines[id]) throw new Error("Replaced row " + id)
      const button = row.querySelector("button")
      if (button.disabled) throw new Error("Disabled row " + id)
      const quantity = dense + (id === 0 ? sparse : 0)
      if (notes) {
        const marked = quantity % 2
        total += marked
        assertLabel(button.textContent, "Note " + id)
        assertLabel(button.getAttribute("aria-pressed"), String(!!marked))
      } else {
        const amount = (400 + (id % 101)) * quantity
        total += amount
        assertLabel(button.textContent, "Blend " + id + " × " + quantity)
        assertLabel(row.querySelector("span").textContent, String(amount))
      }
    }
    const fee = total > 0 && total < 12500 ? 800 : 0
    assertLabel(
      output.textContent,
      notes ? total + " selected" : total + " + " + fee + " = " + (total + fee),
    )
  }
  function assertLabel(actual, expected) {
    if (actual !== expected) throw new Error("Expected " + expected + ", saw " + actual)
  }
  function time(button, count) {
    const t = performance.now()
    for (let i = 0; i < count; i++) button.click()
    return (performance.now() - t) / count
  }
  function frame() {
    return new Promise(requestAnimationFrame)
  }
  verify(0, 0)
  const sparse = time(first, edits)
  verify(edits, 0)
  const dense = time(all, batches)
  verify(edits, batches)
  if (notes) {
    reverse.click()
    assertLabel(reverse.textContent, "Oldest first")
    const reordered = document.querySelectorAll("li")
    if (
      lines.some((row, i) => reordered[size - i - 1] !== row) ||
      document.activeElement !== field ||
      field.value !== "Field notes" ||
      field.selectionStart !== 2 ||
      field.selectionEnd !== 7 ||
      field.selectionDirection !== "backward"
    )
      throw new Error("Reordering lost field identity, focus, edits or selection")
  }
  verifyTask("Saving…", 1)
  requests[0].reject(new Error("Offline"))
  await frame()
  verifyTask("Retry", 1)
  save.click()
  verifyTask("Saving…", 2)
  requests[1].resolve()
  await frame()
  verifyTask("Save again", 2)
  save.click()
  verifyTask("Saving…", 3)
  close()
  if (!requests[2].signal.aborted) throw new Error("Disposal left an active save")
  if (document.body.childNodes.length) throw new Error("Disposal left nodes")
  return { mount, sparse, dense }
}

// Trace a separate, trusted input on a fresh screen. Match the mouse release
// to its compositor presentation, even if other frames arrive in between.
async function presentation(page, { devtools, name, size }) {
  const dispose = await page.evaluateHandle(
    ({ name, size }) => window.bench[name](size, async () => {}),
    { name, size },
  )
  const first = page.locator("li button").first()
  const events = []
  devtools.on("Tracing.dataCollected", ({ value }) => {
    for (const event of value)
      if (
        event.name === "EventTiming" ||
        event.name === "SubmitCompositorFrameToPresentationCompositorFrame"
      )
        events.push(event)
  })
  await devtools.send("Tracing.start", { categories: "devtools.timeline,benchmark,input" })
  await first.click()
  if (name === "fieldnotes") assert.equal(await first.getAttribute("aria-pressed"), "true")
  else assert.equal(await first.textContent(), "Blend 0 × 1")
  // Wait for presentation feedback. Event Timing can omit clicks under 16 ms,
  // so bound the wait and always require the actual compositor trace below.
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        let remaining = 8
        let frame = requestAnimationFrame(check)
        const observer = new PerformanceObserver((entries) => {
          if (entries.getEntriesByName("click").length) finish()
        })
        observer.observe({ type: "event", buffered: true, durationThreshold: 16 })
        function check() {
          if (--remaining) frame = requestAnimationFrame(check)
          else finish()
        }
        function finish() {
          cancelAnimationFrame(frame)
          observer.disconnect()
          resolve()
        }
      }),
  )
  const complete = new Promise((resolve) => devtools.once("Tracing.tracingComplete", resolve))
  await devtools.send("Tracing.end")
  await complete
  await dispose.evaluate((close) => close())
  await dispose.dispose()
  // Chromium can coalesce mouse move, press and release into one frame.
  // Event Timing preserves the click's own start and presentation timestamps.
  const click = events.find(
    (event) =>
      event.name === "EventTiming" &&
      event.args.data?.type === "click" &&
      event.args.data.interactionId,
  )
  assert.ok(click?.id, "Missing trusted click in Chromium trace")
  const end = events.find(
    (event) =>
      event.name === "EventTiming" &&
      event.ph === "e" &&
      event.pid === click.pid &&
      event.id === click.id,
  )
  const presented = events.some(
    (event) =>
      event.name === "SubmitCompositorFrameToPresentationCompositorFrame" &&
      event.ph === "e" &&
      event.pid === click.pid &&
      event.ts === end?.ts,
  )
  assert.ok(presented, "Missing presentation for the clicked row")
  return (end.ts - click.ts) / 1000
}

const workload = { size: 1000, edits: 31, batches: 7 }
const browser = await chromium.launch()
const runs = new Map()
try {
  for (const optimize of [false, true, true, false, false, true]) {
    const { code, build, gzip } = await bundle(optimize)
    for (const name of ["fieldnotes", "roastery"]) {
      const page = await browser.newPage({ offline: true })
      const devtools = await page.context().newCDPSession(page)
      async function heap() {
        await devtools.send("HeapProfiler.collectGarbage")
        return (await devtools.send("Runtime.getHeapUsage")).usedSize
      }
      await page.addScriptTag({ content: code })
      const before = await heap()
      const times = await page.evaluate(exercise, { name, ...workload })
      const retained = (await heap()) - before
      times.presentation = await presentation(page, { devtools, name, size: workload.size })
      const label = name + " " + (optimize ? "optimized" : "conservative")
      if (!runs.has(label)) runs.set(label, [])
      runs.get(label).push({ build, gzip, ...times, retained })
      await page.close()
    }
  }
  console.log(
    "Median of 3 runs, Chromium",
    browser.version(),
    workload.size,
    "rows. Build and gzip cover both screens.",
  )
  console.log(
    `Milliseconds for build, first mount and per click (${workload.edits} sparse, ${workload.batches} dense) without forcing layout.`,
  )
  console.log(
    "presentation measures a trusted mouse release to matching compositor presentation in headless Chromium (ms).",
  )
  console.log(
    "Bytes for gzip and retained JS heap delta after disposal and GC, including engine noise.",
  )
  const table = {}
  for (const [name, trials] of runs) {
    table[name] = {}
    for (const key in trials[0]) {
      const median = trials.map((t) => t[key]).sort((a, b) => a - b)[1]
      table[name][key] = Number(median.toFixed(3))
    }
  }
  console.table(table)
} finally {
  await browser.close()
}
