import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

import { compile, serve } from "./build.mjs"

const root = resolve(import.meta.dirname, "../..")
const numbers = (n) => Array.from({ length: n }, (_, i) => i)
const domains = numbers(10)
const screens = numbers(20)

// Each route has a separate factory and a real TSX consumer of its injected source.
function screen(domain, { id, requireAudit = false }) {
  return `/** @jsxImportSource @understudy-build/fsm/dom */
import { source, type Source } from "@understudy-build/fsm/dom"

type Needs = { total: Source<number>${requireAudit ? "; audit: (action: string) => void" : ""} }

export function screen({ total }: Needs) {
  function Screen() {
    const count = source(total)
    return <article>Team ${domain} / View ${id} / Waiting {count}</article>
  }
  return Screen
}
`
}

export function generate(dir) {
  const write = (file, source) => writeFileSync(resolve(dir, file), source)
  write(
    "tsconfig.json",
    JSON.stringify({
      extends: "../../tsconfig.json",
      compilerOptions: { paths: {} },
      include: ["**/*.ts", "**/*.tsx"],
    }),
  )
  for (const domain of domains) {
    mkdirSync(resolve(dir, `team${domain}`))
    for (const id of screens) write(`team${domain}/view${id}.tsx`, screen(domain, { id }))
    const views = screens.map(
      (id) => `    () => import("./view${id}.js").then(m => m.screen({ total })),`,
    )
    write(
      `team${domain}/index.ts`,
      `import type { Source } from "@understudy-build/fsm/dom"

export function routes({ total }: { total: Source<number> }) {
  return [
${views.join("\n")}
  ]
}
`,
    )
  }
  const teams = domains.map((domain) => `  () => import("./team${domain}/index.js"),`)
  write(
    "shell.ts",
    `import { mount } from "@understudy-build/fsm/dom"

const teams = [
${teams.join("\n")}
]
const total = { get: () => 3, subscribe: () => () => {} }
let remove: (() => void) | undefined
let generation = 0
export async function visit(team: number, page: number) {
  const request = ++generation
  const group = await teams[team]!()
  if (request !== generation) return
  const Screen = await group.routes({ total })[page]!()
  if (request !== generation) return
  remove?.()
  remove = mount(document.body, Screen)
}
`,
  )
}

export function typecheck(dir) {
  const result = spawnSync(
    resolve(root, "node_modules/.bin/tsrs"),
    ["-p", dir, "--pretty", "false"],
    {
      cwd: root,
      encoding: "utf8",
    },
  )
  if (result.error) throw result.error
  return { status: result.status, output: result.stdout + result.stderr }
}

export async function checkScale(browser) {
  const artifacts = resolve(root, "artifacts")
  mkdirSync(artifacts, { recursive: true })
  const dir = mkdtempSync(resolve(artifacts, "domains-"))
  try {
    generate(dir)
    const clean = typecheck(dir)
    assert.equal(clean.status, 0, clean.output)
    const files = await compile(resolve(dir, "shell.ts"))
    const page = await browser.newPage()
    try {
      page.setDefaultTimeout(10_000)
      const loaded = await serve(page, { files, script: "window.visit = app.visit" })
      const modules = () => loaded.filter((source) => source.startsWith("team"))
      assert.deepEqual(modules(), [])
      await page.evaluate(() => window.visit(3, 8))
      assert.equal(await page.getByRole("article").textContent(), "Team 3 / View 8 / Waiting 3")
      assert.deepEqual(modules(), ["team3/index.ts", "team3/view8.tsx"])
      await page.evaluate(() => window.visit(3, 9))
      assert.equal(await page.getByRole("article").textContent(), "Team 3 / View 9 / Waiting 3")
      assert.deepEqual(modules(), ["team3/index.ts", "team3/view8.tsx", "team3/view9.tsx"])
    } finally {
      await page.close()
    }

    writeFileSync(resolve(dir, "team3/view8.tsx"), screen(3, { id: 8, requireAudit: true }))
    const bad = typecheck(dir)
    assert.notEqual(bad.status, 0)
    const errors = bad.output.split("\n").filter((line) => line.includes("error TS"))
    assert.equal(errors.length, 1, bad.output)
    const match = /team3\/index\.ts\((\d+),\d+\): error TS\d+/.exec(errors[0])
    assert.ok(match, bad.output)
    assert.match(bad.output, /audit/)
    const routes = readFileSync(resolve(dir, "team3/index.ts"), "utf8").split("\n")
    assert.match(routes[Number(match[1]) - 1], /view8\.js/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
