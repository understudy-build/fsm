import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

import { fsm } from "@understudy-build/fsm/vite"
import { chromium } from "playwright"
import { createServer } from "vite"

import { generate, typecheck } from "./scale.mjs"

const project = resolve(import.meta.dirname, "../..")
const artifacts = resolve(project, "artifacts")
mkdirSync(artifacts, { recursive: true })

// Keep the full lazy import graph and accept one screen at the application
// boundary. A full reload would lose the update counter and fail this check.
const entry = `/// <reference types="vite/client" />
import "./shell.js"
import { mount } from "@understudy-build/fsm/dom"
import { screen } from "./team3/view8.tsx"

const total = { get: () => 3, subscribe: () => () => {} }
let close = mount(document.body, screen({ total }))
let updates = 0
if (import.meta.hot) import.meta.hot.accept("./team3/view8.tsx", (next) => {
  if (typeof next?.screen !== "function") throw Error("Missing screen after edit")
  close()
  close = mount(document.body, next.screen({ total }))
  document.title = String(++updates)
})
`

function memory() {
  globalThis.gc()
  const { heapUsed, rss } = process.memoryUsage()
  return { heap: heapUsed / 2 ** 20, rss: rss / 2 ** 20 }
}

async function trial(browser) {
  const root = mkdtempSync(resolve(artifacts, "dev-"))
  const page = await browser.newPage()
  let server
  try {
    page.setDefaultTimeout(10_000)
    generate(root)
    writeFileSync(resolve(root, "index.html"), '<script type="module" src="/app.ts"></script>')
    writeFileSync(resolve(root, "app.ts"), entry)
    const checked = typecheck(root)
    assert.equal(checked.status, 0, checked.output)
    const file = resolve(root, "team3/view8.tsx")
    const source = readFileSync(file, "utf8")
    const sibling = "/team3/view9.tsx"
    let notified
    let compiled
    let misses = 0
    const before = memory()
    const start = performance.now()
    server = await createServer({
      root,
      configFile: false,
      logLevel: "error",
      optimizeDeps: { noDiscovery: true },
      server: { host: "127.0.0.1", port: 0, fs: { allow: [project] } },
      plugins: [
        {
          name: "measure-notification",
          enforce: "pre",
          watchChange(id) {
            if (id === file) notified = performance.now()
          },
        },
        fsm(),
        {
          name: "measure-edits",
          transform(_code, id) {
            if (id === file) compiled = performance.now()
            if (id === root + sibling) misses++
          },
        },
      ],
    })
    await server.listen()
    await page.goto(server.resolvedUrls.local[0])
    const article = page.getByRole("article")
    await article.waitFor()
    const cold = performance.now() - start
    const client = server.environments.client
    await client.transformRequest(sibling)
    assert.equal(misses, 1)
    const edits = []
    for (let i = 1; i <= 7; i++) {
      const edit = performance.now()
      writeFileSync(file, source.replace("Waiting", "Edit " + i))
      await page.waitForFunction((n) => document.title === String(n), i)
      const visible = performance.now() - edit
      assert.equal(await article.textContent(), `Team 3 / View 8 / Edit ${i} 3`)
      assert.ok(notified > edit && compiled > notified)
      edits.push({ compile: compiled - notified, visible })
      await client.transformRequest(sibling)
    }
    const after = memory()
    return {
      cold,
      heap: after.heap - before.heap,
      rss: after.rss - before.rss,
      misses: misses - 1,
      edits,
    }
  } finally {
    await page.close()
    await server?.close()
    rmSync(root, { recursive: true, force: true })
  }
}

function median(values) {
  return Number(values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(1))
}

const browser = await chromium.launch()
try {
  const runs = []
  for (let i = 0; i < 3; i++) runs.push(await trial(browser))
  const edits = runs.flatMap((r) => r.edits)
  console.log(
    "200 screens, 3 fresh servers, 7 edits per server. Median ms for server creation to first screen, Vite file notification to transform, and disk write to browser update. Node memory deltas in MiB after GC.",
  )
  console.table({
    cold: median(runs.map((r) => r.cold)),
    compile: median(edits.map((e) => e.compile)),
    visible: median(edits.map((e) => e.visible)),
    heap: median(runs.map((r) => r.heap)),
    rss: median(runs.map((r) => r.rss)),
    siblingRebuilds: runs.reduce((n, r) => n + r.misses, 0),
  })
} finally {
  await browser.close()
}
