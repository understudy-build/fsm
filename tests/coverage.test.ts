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

function inspect(code: string, files: Record<string, string> = {}) {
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
    for (const [file, contents] of Object.entries(files))
      writeFileSync(resolve(root, file), contents)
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
        factories: [...analyzer.factories(file)].map((pos) =>
          source.slice(pos, source.indexOf("(", pos)),
        ),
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

it("restricts switch evidence to reachable states, including fallthrough and break", () => {
  const result = inspect(`
    function Save() {
      const current = machine(save, options)
      switch (current.state) {
        case "idle":
          return <Retry session={current}/>
        case "saving":
          return <output>Saving</output>
        case "saved":
          return <output>Saved</output>
      }
      return <div/>
    }
    function EmptyDefault() {
      const current = machine(save, options)
      switch (current.state) {
        case "idle":
        case "saving":
        case "saved":
          return <output>Done</output>
        default: return null
      }
    }
    function Complete() {
      const current = machine(save, options)
      switch (current.state) {
        case "idle": break
        default:
        case "saving":
          return <Retry session={current}/>
        case "saved": return <output>Saved</output>
      }
      return <button>Save</button>
    }
    function Duplicate() {
      const current = machine(save, options)
      switch (current.state) {
        case "idle": break
        case "saving":
        case "saved":
          return <output>Done</output>
      }
      return <output>Ready</output>
    }`)
  expect(result.issues).toMatchObject([
    { level: "error", message: expect.stringContaining('Save does not handle "failed".') },
    { level: "error", message: expect.stringContaining('EmptyDefault does not handle "failed".') },
    { level: "error", message: expect.stringContaining('Duplicate does not handle "failed".') },
  ])
})

it("accepts a rendered switch fallback before or after the last clause", () => {
  const result = inspect(`
    function Save() {
      const current = machine(save, options)
      switch (current.state) {
        case "idle": return <button>Save</button>
        case "saving": return <output>Saving</output>
        case "saved": return <output>Saved</output>
      }
      return <button>Retry</button>
    }
    function Status() {
      const current = machine(save, options)
      switch (current.state) {
        case "idle": return <button>Save</button>
        default: return <button>Retry</button>
        case "saving": return <output>Saving</output>
        case "saved": return <output>Saved</output>
      }
    }`)
  expect(result.issues).toEqual([])
})

it("follows imported render helpers and typed components separately for each argument", () => {
  const result = inspect(
    `
    import { render } from "./helpers.js"
    function Save() {
      const session = machine(save, options)
      const other = machine(save, options)
      const props = { session }
      return <>
        {render(other, props)}
        {session.accepts("submit") && <button>Save</button>}
        {session.is("saved") && <output>Saved</output>}
        {session.is("saving") && <output>Saving</output>}
      </>
    }`,
    {
      "helpers.tsx": `
      import type * as f from "@understudy-build/fsm"
      import type { save } from "./model.js"
      import { Retry } from "./retry.js"
      type Session = f.ViewOf<typeof save>
      type Props = {session: Session}
      const Status: (props: Props) => ReturnType<typeof Retry> = props => <Retry session={props.session}/>
      export function render(first: Session, props: Props) {
        return <>{first.send.submit && <button>Save</button>}<Status session={props.session}/></>
      }`,
    },
  )
  expect(result.issues).toMatchObject([
    {
      pos: result.source.indexOf("machine(save", result.source.indexOf("const other")),
      level: "error",
      message: expect.stringContaining("failed  Missing"),
    },
  ])
})

it("distinguishes known missing coverage in a helper from a recursive or opaque call", () => {
  const result = inspect(
    `
    import { missing, cycle } from "./helpers.js"
    function Missing() {
      const session = machine(save, options)
      return <output>{missing(session)}</output>
    }
    function Recursive() {
      const session = machine(save, options)
      return <output>{cycle({ session })}</output>
    }`,
    {
      "helpers.ts": `
      import type * as f from "@understudy-build/fsm"
      import type { save } from "./model.js"
      type Session = f.ViewOf<typeof save>
      export const missing = (current: Session) => current.state === "idle" ? "Idle" : ""
      export function cycle(props: {session: Session}): string { return cycle(props) }`,
    },
  )
  expect(result.issues).toMatchObject([
    { level: "error", message: expect.stringContaining("Missing does not handle") },
    {
      level: "warning",
      message: expect.stringContaining("Recursive state coverage is incomplete at cycle"),
    },
  ])
})

it("reports an imported start reached during preparation at its local call and original source", () => {
  const result = inspect(
    `
    import { start as connect } from "./client.js"
    function prepare() { connect() }
    function Screen() {
      prepare()
      return <button onClick={connect}>Reload</button>
    }`,
    {
      "client.ts": `import { QueryClient } from "@tanstack/query-core"
      const client = new QueryClient()
      export function start() { client.mount() }`,
    },
  )
  expect(result.issues).toMatchObject([
    {
      level: "error",
      pos: result.source.indexOf("prepare()", result.source.indexOf("function Screen")),
      message: expect.stringMatching(/QueryClient\.mount\(\).*client\.ts:3:/),
    },
  ])
})

it("follows immediately called helpers without treating deferred or opaque callbacks as starts", () => {
  const result = inspect(`
    import { QueryClient } from "@tanstack/query-core"
    const client = new QueryClient()
    function connect() { client.mount() }
    function cycle() { cycle() }
    declare function register(callback: () => void): void
    connect()
    function Screen() {
      register(connect)
      register(() => client.mount())
      dom.onDispose(connect)
      cycle()
      return <button onClick={() => connect()}>Connect</button>
    }
    function Broken() {
      (() => client.mount())()
      return <></>
    }`)
  expect(result.issues).toMatchObject([
    {
      level: "error",
      pos: result.source.lastIndexOf("client.mount()"),
      message: expect.stringContaining("QueryClient.mount()"),
    },
  ])
})

it("finds the supplying call through imported factories, named returns and immutable aliases", () => {
  const result = inspect(
    `
    import { bind, form as construct, tools } from "./factories.js"
    function workspace(label: string) {
      const fields = construct(label)
      return fields
    }
    const make = bind
    const First = make("work")
    const home = workspace("home")
    const Last = construct("third").Label
    const unrelated = tools()
    declare function plugin(): { Label: typeof First }
    const unknown = plugin()
    const recursive = () => recursive()
    const cycle = recursive()`,
    {
      "factories.tsx": `
      export function bind(text: string) {
        function Label() { return <output>{text}</output> }
        return Label
      }
      export function form(text: string) {
        const Label = bind(text)
        return { Label }
      }
      export function tools() { return { Format: () => "not a component" } }`,
    },
  )
  expect(result.factories).toEqual(["make", "workspace", "construct"])
})

it("marks each branch of an imported factory call while keeping the wrapper's delegates unmarked", () => {
  const result = inspect(`
    function create(text: string) {
      const Label = () => <output>{text}</output>
      return { Label }
    }
    function wrapped(text: string) {
      const fields = create(text)
      return fields
    }
    declare const condition: boolean
    const view = condition ? create("Home") : wrapped("Work")`)
  expect(result.factories).toEqual(["create", "wrapped"])
})

it("resolves switch labels by value and keeps opaque calls local to their branch", () => {
  const result = inspect(`
    declare function plugin(session: f.ViewOf<typeof save>): string
    const failed = "idle"
    function Save() {
      const current = machine(save, options)
      switch (current.state) {
        case failed: return <output>{plugin(current)}</output>
        case "saving": return <output>Saving</output>
        case "saved": return <output>Saved</output>
        default: return null
      }
    }`)
  expect(result.issues).toMatchObject([
    { level: "error", message: expect.stringContaining('Save does not handle "failed".') },
  ])
})

it("keeps a guarded child out of states excluded by compound conditions", () => {
  const result = inspect(`
    declare const visible: boolean
    function Save() {
      const current = machine(save, options)
      return <>
        {visible && current.is("idle") && <Retry session={current}/>}
        {current.is("saved") || current.is("saving") ? <Retry session={current}/> : null}
      </>
    }`)
  expect(result.issues).toMatchObject([
    { level: "error", message: expect.stringContaining('Save does not handle "failed".') },
  ])
})

it("does not mistake an opaque function's type for its implementation", () => {
  const result = inspect(`
    import { QueryClient } from "@tanstack/query-core"
    const client = new QueryClient()
    const startup = () => client.mount()
    declare const configure: typeof startup
    declare const Replacement: typeof Retry
    function Screen() {
      configure()
      const current = machine(save, options)
      return <Replacement session={current}/>
    }`)
  expect(result.issues).toMatchObject([
    { level: "warning", message: expect.stringContaining("incomplete at Replacement") },
  ])
})

it("keeps a view's origin through helper returns, including projected action and state aliases", () => {
  const result = inspect(
    `
    import { actions, session, state } from "./selectors.js"
    function Save() {
      const current = machine(save, options)
      const other = machine(save, options)
      const {submit} = actions(current)
      return <>
        {submit && <button>Save</button>}
        {state(current) === "saving" && <output>Saving</output>}
        {state(current) === "saved" && <output>Saved</output>}
        <Retry session={session(other, current)} />
      </>
    }`,
    {
      "selectors.ts": `
      import type * as f from "@understudy-build/fsm"
      import type { save } from "./model.js"
      type Session = f.ViewOf<typeof save>
      export const actions = (view: Session) => view.send
      export function state(view: Session) { return view.state }
      export const session = (_other: Session, current: Session) => current`,
    },
  )
  expect(result.issues).toMatchObject([
    {
      pos: result.source.indexOf("machine(save", result.source.indexOf("const other")),
      level: "error",
      message: expect.stringContaining("failed  Missing"),
    },
  ])
})
