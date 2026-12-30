import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

import { fireEvent, within } from "@testing-library/dom"
import { fsm } from "@understudy-build/fsm/vite"
import { Window } from "happy-dom"
import { build } from "vite"

// Run inside a fresh installation. Resolve the declarations, compiler and
// runtime through the package's public exports, including in a lazy screen.
const root = resolve("native")
mkdirSync(root)
const write = (name, source) => writeFileSync(resolve(root, name), source)
write(
  "tsconfig.json",
  JSON.stringify({
    compilerOptions: {
      strict: true,
      target: "ES2022",
      module: "NodeNext",
      jsx: "react-jsx",
      jsxImportSource: "@understudy-build/fsm/dom",
    },
  }),
)
write("ui.ts", 'export { machine as local } from "@understudy-build/fsm/dom"')
write(
  "app.tsx",
  `
import * as f from "@understudy-build/fsm"
import { afterCommit, mount } from "@understudy-build/fsm/dom"
import { local } from "./ui.js"

const count = f.machine({state:"active", data:0}, {
  active: f.on(f.data<number>, { add: f.to("active", n => n+1) }),
})
function Counter() {
  const { data, send } = local(count)
  const committed = afterCommit()
  let next: HTMLInputElement | undefined
  function increment() {
    send.add()
    committed(() => next?.focus())
  }
  return <>
    <button onClick={increment}>{data}</button>
    {data === 2 && <input aria-label="Next task" ref={input => { next = input }} />}
  </>
}
export const close = mount(document.body, () => <Counter />)
export const load = () => import("./save.js")
`,
)
const retry = "{retry && <button onClick={retry}>Retry</button>}"
const guide = readFileSync("node_modules/@understudy-build/fsm/docs/dom.md", "utf8")
const screen = guide.match(/```tsx\n(\/\/ save\.tsx[\s\S]*?)```/)[1]
assert.ok(screen.includes(retry))
write("save.tsx", screen)
function compile(entry) {
  return build({
    root,
    plugins: [fsm()],
    logLevel: "silent",
    configFile: false,
    define: { "process.env.NODE_ENV": '"production"' },
    build: {
      lib: { entry: resolve(root, entry), formats: ["es"], fileName: () => "app.js" },
    },
  })
}
const [app] = await compile("app.tsx")
const entry = app.output.find((file) => file.isEntry)
assert.equal(entry.dynamicImports.length, 1)
assert.ok(!entry.code.includes("Retry"))
for (const chunk of app.output) {
  if (chunk.type !== "chunk") continue
  for (const id of chunk.moduleIds)
    assert.doesNotMatch(
      id,
      /tanstack|tsrs|testing-library|dist\/(compiler\/|check\.js|dom\/trace\.js)/,
    )
}

const window = new Window()
globalThis.document = window.document
globalThis.Node = window.Node
globalThis.window = window
const page = within(document.body)
try {
  // Produced above in the temporary consumer directory.
  const bundle = "./native/dist/app.js"
  const counter = await import(bundle)
  const button = page.getByRole("button", { name: "0" })
  fireEvent.click(button)
  fireEvent.click(button)
  assert.equal(page.getByRole("button", { name: "2" }), button)
  assert.equal(document.activeElement, page.getByRole("textbox", { name: "Next task" }))
  const saver = await counter.load()
  const status = page.getByRole("status")
  fireEvent.click(page.getByRole("button", { name: "Save" }))
  fireEvent.click(await page.findByRole("button", { name: "Retry" }))
  assert.equal(await page.findByText("Saved"), status)
  saver.close()
  counter.close()
  assert.equal(document.body.childNodes.length, 0)
  write("save.tsx", screen.replace(retry, ""))
  await assert.rejects(compile("app.tsx"), /Save does not handle "failed"/)

  // A lazy screen cannot borrow coverage from a child that only mounts in idle.
  write(
    "retry.tsx",
    `
    export function Retry({session}: {session: {send: {retry?: () => unknown}}}) {
      return <>{session.send.retry && <button onClick={session.send.retry}>Retry</button>}</>
    }`,
  )
  write(
    "save.tsx",
    screen.slice(0, screen.indexOf("  const { submit, retry }")) +
      `
    switch (view.state) {
      case "idle": return <><button onClick={view.send.submit}>Save</button><Retry session={view}/></>
      case "saving": return <output>Saving</output>
      case "saved": return <output>Saved</output>
    }
    return <div/>
  }
  import { Retry } from "./retry.js"
  export const close = mount(document.body, () => <Save/>)
  `,
  )
  await assert.rejects(compile("app.tsx"), /Save does not handle "failed"/)

  // The packed, multi-module example uses file pragmas outside this app's tsconfig.
  await compile("../dom-demo.tsx")
  const notebook = await import(bundle + "?notebook")
  assert.equal((await page.findByDisplayValue("Budget")).tagName, "TEXTAREA")
  assert.equal(page.getByDisplayValue("Recipes").tagName, "TEXTAREA")
  notebook.close()
  assert.equal(document.body.childNodes.length, 0)

  // Production splits the read-only report from the two account inboxes.
  const [workspace] = await compile("../workspace.tsx")
  const shell = workspace.output.find((file) => file.isEntry)
  assert.equal(shell.dynamicImports.length, 1)
  assert.ok(!shell.code.includes("Delivery report"))
  const { desk } = await import(bundle + "?workspace")
  const click = (name) => fireEvent.click(page.getByRole("button", { name }))
  const close = desk(document.body)
  click("Queue reply")
  click("Reports")
  assert.equal((await page.findByRole("status", { name: "Delivery report" })).textContent, "held")
  click("Fern")
  assert.equal(page.getByRole("status", { name: "Reply" }).textContent, "idle")
  click("Aster")
  assert.equal(page.getByRole("status", { name: "Reply" }).textContent, "held")
  close()

  // Delay only the loader. Both paths use the real compiled route and owner.
  const reports = await import("./native/dist/" + shell.dynamicImports[0])
  let offline = true
  const stop = desk(document.body, async () => {
    if (offline) throw new Error("Cannot fetch route")
    return reports
  })
  click("Reports")
  assert.match((await page.findByRole("alert")).textContent, /Report unavailable/)
  offline = false
  click("Reports")
  assert.equal((await page.findByRole("status", { name: "Delivery report" })).textContent, "idle")
  stop()

  for (const fail of [false, true]) {
    for (const shutdown of [false, true]) {
      const delayed = Promise.withResolvers()
      const dispose = desk(document.body, () => delayed.promise)
      click("Reports")
      if (shutdown) dispose()
      else click("Fern")
      if (fail) delayed.reject(new Error("Cannot fetch route"))
      else delayed.resolve(reports)
      await delayed.promise.catch(() => {})
      if (!shutdown) {
        assert.ok(page.getByRole("heading", { name: "Fern · Ticket 1042" }))
        assert.ok(page.getByRole("button", { name: "Queue reply" }))
        assert.equal(page.queryByRole("alert"), null)
        dispose()
      }
      assert.equal(document.body.childNodes.length, 0)
    }
  }

  // Run the supplied behavioral specification in the same consumer.
  await compile("../save.check.tsx")
  const { checkSave } = await import(bundle + "?check")
  const result = checkSave()
  assert.equal(result.status, "checked", JSON.stringify(result, Object.getOwnPropertyNames(result)))
  assert.equal(document.body.childNodes.length, 0)
} finally {
  await window.happyDOM.close()
}
