import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

import { expect, it } from "vitest"

import { coverage } from "../src/compiler/coverage.js"

const model = `import * as f from "@understudy-build/fsm"
export { machine as own } from "@understudy-build/fsm/dom"
export const save = f.machine("idle", {
  idle: { submit: "saving" },
  saving: { persist: f.task({ done: "saved", fail: "failed" }) },
  failed: { retry: "saving" },
  saved: {},
})
export const options = { tasks: { persist: async () => {} } }
`
const retry = `import type * as f from "@understudy-build/fsm"
import type { save } from "./model.js"
export function Retry({ session: view }: { session: f.ViewOf<typeof save> }) {
  const { retry: again } = view.send
  return <>{again && <button onClick={again}>Retry</button>}</>
}`

function inspect(code: string) {
  const root = mkdtempSync(resolve(".test-coverage-"))
  try {
    writeFileSync(
      resolve(root, "tsconfig.json"),
      JSON.stringify({
        extends: "../tsconfig.json",
        include: ["*.ts", "*.tsx"],
        compilerOptions: { jsxImportSource: "@understudy-build/fsm/dom" },
      }),
    )
    writeFileSync(resolve(root, "model.ts"), model)
    writeFileSync(resolve(root, "retry.tsx"), retry)
    const file = resolve(root, "app.tsx")
    const source = `import { own as machine, save, options } from "./model.js"
import { Retry } from "./retry.js"
import * as f from "@understudy-build/fsm"
import * as dom from "@understudy-build/fsm/dom"
${code}`
    writeFileSync(file, source)
    const analyzer = coverage(root)
    try {
      return {
        issues: analyzer.check(file),
        calls: [...analyzer.resources(file)].map(([pos, name]) => [
          source.slice(pos, source.indexOf("(", pos)),
          name,
        ]),
        target: analyzer.jsxImportSource(file),
        source,
      }
    } finally {
      analyzer.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

it("tracks a renamed re-export and a borrowed view through an imported component", () => {
  const result = inspect(`
    function Save() {
      const session = f.actor(save, options)
      const first = machine(save, options)
      const second = dom.actor(session)
      const alias = first
      const { submit } = alias.send
      const label = first.state === "saving" ? "Saving…" : first.is("saved") ? "Saved" : ""
      return <>
        {submit && <button onClick={submit}>Submit</button>}
        <output>{label}</output>
        <Retry session={alias} />
        <output>{second.match({ idle: () => "", saving: () => "", saved: () => "", otherwise: () => "" })}</output>
      </>
    }`)
  expect(result.target).toBe("@understudy-build/fsm/dom")
  expect(result.calls).toEqual([
    ["machine", "machine"],
    ["dom.actor", "actor"],
  ])
  expect(result.issues).toEqual([])
})

it("keeps evidence local to each origin and ignores unused expressions and event handlers", () => {
  const result = inspect(`
    function Save() {
      const first = machine(save, options)
      const second = machine(save, options)
      const { submit, retry } = first.send
      const unused = first.state === "failed"
      return <>
        {submit && <button onClick={submit}>Save</button>}
        <output>{first.state === "saving" ? "Saving…" : first.state === "saved" ? "Saved" : ""}</output>
        <button onClick={() => first.state === "failed" && retry?.()}>Cancel</button>
        <Retry session={second} />
        <output>{second.state}</output>
      </>
    }`)
  expect(result.issues).toMatchObject([
    {
      level: "error",
      pos: result.source.indexOf("machine(save"),
      message: expect.stringContaining('Save does not handle "failed".'),
    },
  ])
})

it("counts a fallback only for the last remaining state and reads typed lookup keys", () => {
  const result = inspect(`
    const labels = { idle: "Ready", saving: "Saving", saved: "Saved", failed: "Failed" }
    function Status() {
      const { state } = machine(save, options)
      return <output>{labels[state]}</output>
    }
    function Partial() {
      const v = machine(save, options)
      return <span>{v.match({ idle: () => "Idle", otherwise: () => "Busy" })}</span>
    }`)
  expect(result.issues).toMatchObject([
    { level: "error", message: expect.stringContaining("Partial does not handle") },
  ])
})

it("warns when a view escapes into a library, without executing application code", () => {
  const result = inspect(`
    declare function plugin(view: f.ViewOf<typeof save>): string
    throw new Error("never execute modules to discover state names")
    const Screen = () => {
      const v = machine(save, options)
      return <div>{plugin(v)}</div>
    }`)
  expect(result.issues).toMatchObject([
    { level: "warning", message: expect.stringContaining("incomplete at plugin") },
  ])
})

it("validates omissions at the binding, including redundant and unknown names", () => {
  const result = inspect(`
    function Save() {
      // fsm-ignore failed
      const v = machine(save, options)
      return <output>{v.match({ idle: () => "Ready", saving: () => "Saving", saved: () => "Saved", otherwise: () => "Failed" })}</output>
    }
    function Status() {
      // fsm-ignore tyop
      const view = machine(save, options)
      return <output>{view.state}</output>
    }
    function SaveLater() {
      // fsm-ignore failed
      const x = machine(
        save,
        options,
      )
      return <div>
        {x.accepts("submit") && <button>Submit</button>}
        {x.state === "saving" && <span>Saving…</span>}
        {x.state === "saved" && <span>Saved</span>}
      </div>
    }`)
  expect(result.issues).toMatchObject([
    { level: "error", message: expect.stringContaining('Redundant fsm-ignore state "failed"') },
    { level: "error", message: expect.stringContaining('Unknown fsm-ignore state "tyop"') },
    { level: "warning", message: expect.stringContaining('intentionally ignores "failed"') },
  ])
})

it("identifies QueryClient.mount by symbol and only reports a direct render start", () => {
  const result = inspect(`
    import { QueryClient } from "@tanstack/query-core"
    const client = new QueryClient()
    client.mount()
    function Screen() {
      const machine = () => ({ mount() {} })
      machine().mount()
      client.mount()
      return <button onClick={() => client.mount()}>Start</button>
    }`)
  expect(result.calls).toEqual([])
  expect(result.issues).toMatchObject([
    {
      level: "error",
      pos: result.source.indexOf("client.mount()", result.source.indexOf("function Screen")),
      message: expect.stringContaining("QueryClient.mount()"),
    },
  ])
})

it("does not borrow a retry control hidden behind an unrelated state", () => {
  const result = inspect(`
    function Save() {
      const view = machine(save, options)
      const pending = view.state === "saving"
      return <>
        {view.accepts("submit") && <button>Save</button>}
        {pending && <Retry session={view} />}
        {view.is("saved") && <output>Saved</output>}
      </>
    }`)
  expect(result.issues).toMatchObject([
    { level: "error", message: expect.stringContaining('Save does not handle "failed".') },
  ])
})

it("follows a local immutable alias but keeps unrelated methods separate", () => {
  const result = inspect(`
    const create = dom.machine
    function Screen() {
      const current = create(save, options)
      const other = { machine: () => "unrelated" }
      return <output>{other.machine()}</output>
    }`)
  expect(result.calls).toEqual([["create", "machine"]])
  expect(result.issues).toMatchObject([
    { level: "error", message: expect.stringContaining("Screen does not handle") },
  ])
})

it("allows a final rendered fallback for one state after early returns", () => {
  const result = inspect(`
    function Save() {
      const current = dom.machine(save, options)
      const { submit, retry } = current.send
      if (submit) return <button onClick={submit}>Submit</button>
      if (retry) return <button onClick={retry}>Retry</button>
      if (current.state === "saving") return <output>Saving…</output>
      return <output>Saved</output>
    }
    function Partial() {
      const current = dom.machine(save, options)
      if (current.state !== "saved") return <output>Busy</output>
      return <output>Saved</output>
    }`)
  expect(result.issues).toMatchObject([
    { level: "error", message: expect.stringContaining("Partial does not handle") },
  ])
})
