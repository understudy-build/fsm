import assert from "node:assert/strict"
import { resolve } from "node:path"
import { gzipSync } from "node:zlib"

import { chromium } from "playwright"
import { build } from "vite"

import { coverage } from "../dist/compiler/coverage.js"
import { lower } from "../dist/compiler/lower.js"

const entry = resolve("benchmarks/dom.tsx")

async function bundle(optimize) {
  const start = performance.now()
  const analysis = coverage(process.cwd())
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
            assert.deepEqual(analysis.check(file), [])
            const result = lower(code, {
              file,
              optimize,
              resources: analysis.resources(file),
              states: analysis.states(file),
            })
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

// All interactions run in the page so protocol round trips are outside the timings.
async function exercise({ name, size, edits, batches }) {
  const notes = name === "fieldnotes"
  const start = performance.now()
  const close = window.bench[name](size)
  const mount = performance.now() - start
  const lines = Array.from(document.querySelectorAll("li"))
  const first = lines[0].querySelector("button")
  const [all, reverse] = document.querySelectorAll("main > button")
  const field = document.querySelector("input")
  const output = document.querySelector("output")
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
  // Let Chromium render the dense update before measuring an isolated click.
  await frame()
  await frame()
  const click = performance.now()
  first.click()
  await frame()
  const nextFrame = performance.now() - click
  verify(edits + 1, batches)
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
  close()
  if (document.body.childNodes.length) throw new Error("Disposal left nodes")
  return { mount, sparse, dense, nextFrame }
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
    "nextFrame measures a synthetic click to the next frame callback. Actual paint time is unknown.",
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
