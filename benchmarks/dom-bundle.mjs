import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { gzipSync } from "node:zlib"

import { build } from "vite"

import { application } from "../dist/compiler/graph.js"
import { lower } from "../dist/compiler/lower.js"

// Generate identical edit rules at different scales. Computed property names
// would hide both a mapper's write and each dependent input from the compiler.
function budget(root, size) {
  const lines = Array.from({ length: size }, (_, i) => "line" + i)
  function write(file, code) {
    writeFileSync(resolve(root, file), code)
  }
  write(
    "tsconfig.json",
    JSON.stringify({
      extends: "../../tsconfig.json",
      compilerOptions: { paths: {}, jsxImportSource: "@understudy-build/fsm/dom" },
      include: ["*.ts", "*.tsx"],
    }),
  )
  write(
    "model.ts",
    `import * as f from "@understudy-build/fsm"

const initial = { ${lines.map((key) => key + ": 0").join(", ")} }
export const model = f.machine({ state: "open", data: initial }, {
  open: f.on(f.data<typeof initial>, {
    ${lines.map((key) => `${key}: f.stay((before, cents: number) => ({ ...before, ${key}: cents })),`).join("\n    ")}
    increment: f.stay(before => ({ ...before, line0: before.line0 + 1 })),
    raise: f.stay(before => ({
      ${lines.map((key) => `${key}: before.${key} + 1,`).join("\n      ")}
    })),
  }),
})
`,
  )
  write(
    "sheet.tsx",
    `import { machine } from "@understudy-build/fsm/dom"
import { model } from "./model.js"

function change(input: HTMLInputElement, send: (cents: number) => void) {
  const cents = input.valueAsNumber
  if (Number.isSafeInteger(cents) && cents >= 0) send(cents)
}

export function Sheet() {
  const view = machine(model)
  const send = view.send
  return <main>
    <button onClick={send.increment}>Add to first</button>
    <button onClick={send.raise}>Add to all</button>
    ${lines
      .map(
        (key, i) => `<div>
      <label>Line ${i + 1}
        <input type="number" value={String(view.data.${key})} onInput={e => change(e.currentTarget, send.${key})} />
      </label>
      <output aria-label="Annual cost for line ${i + 1}">{view.data.${key} * 12}</output>
    </div>`,
      )
      .join("\n    ")}
  </main>
}
`,
  )
  write(
    "entry.tsx",
    `import { mount } from "@understudy-build/fsm/dom"
import { Sheet } from "./sheet.js"

export function budget() {
  return mount(document.body, () => <Sheet />)
}
`,
  )
  execFileSync(resolve("node_modules/.bin/tsrs"), ["--noEmit", "-p", root], { stdio: "inherit" })
}

// Browser timings and CI size budgets build exactly the same applications.
export function* workloads() {
  yield {
    name: "collections",
    root: process.cwd(),
    entry: resolve("benchmarks/dom.tsx"),
    screens: ["fieldnotes", "roastery"],
    size: 1000,
    edits: 31,
    batches: 7,
    helpers: ["aggregate", "edit", "patch"],
  }
  mkdirSync("artifacts", { recursive: true })
  for (const size of [2, 128]) {
    const root = mkdtempSync(resolve("artifacts/budget-"))
    try {
      budget(root, size)
      yield {
        name: "budget " + size,
        root,
        entry: resolve(root, "entry.tsx"),
        screens: ["budget"],
        size,
        edits: 511,
        batches: 127,
        helpers: size === 2 ? [] : ["fields", "update"],
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
}

export async function nativeBundle({ entry, root, helpers }, optimize) {
  const start = performance.now()
  const analysis = application(root)
  try {
    analysis.entry(entry)
    assert.ok(analysis.screens.has(entry), "Expected a native TSX entry at " + entry)
    for (const screen of analysis.screens.values()) assert.deepEqual(screen.issues, [])
    const emitted = new Set()
    const [
      {
        output: [chunk],
      },
    ] = await build({
      root,
      configFile: false,
      logLevel: "silent",
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [
        {
          name: "native-benchmark",
          enforce: "pre",
          transform(code, file) {
            const plan = analysis.plan(file)
            if (!plan) return
            const result = lower(code, { ...plan, optimize })
            for (const [, helper] of result.matchAll(/\b(aggregate|edit|patch|fields|update) as /g))
              emitted.add(helper)
            return result
          },
        },
      ],
      build: { lib: { entry, name: "bench", formats: ["iife"] }, write: false },
    })
    assert.deepEqual(emitted, new Set(optimize ? helpers : []), entry)
    return { code: chunk.code, build: performance.now() - start, gzip: gzipSync(chunk.code).length }
  } finally {
    analysis.close()
  }
}
