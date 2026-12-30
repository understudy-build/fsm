// @vitest-environment happy-dom
/** @jsxImportSource @understudy-build/fsm/dom */
import { fireEvent, screen } from "@testing-library/dom"
import * as f from "@understudy-build/fsm"
import { machine, mount } from "@understudy-build/fsm/dom"
import { expect, it } from "vitest"

import { bindings } from "../src/compiler/bindings.js"
import { lower } from "../src/compiler/lower.js"
import { syntax } from "../src/compiler/syntax.js"

const counter = f.machine(
  { state: "open", data: 1 },
  {
    open: f.on(f.data<number>, { add: f.stay((count) => count + 1) }),
  },
)

function press(name: string) {
  fireEvent.click(screen.getByRole("button", { name }))
}

it("captures the same input in a local function and a const arrow, including after an await", async () => {
  const sent: string[] = []
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  function Reply({ ticket }: { ticket: number }) {
    async function submit() {
      await gate
      sent.push("function " + ticket)
    }
    const save = async () => {
      await gate
      sent.push("arrow " + ticket)
    }
    return (
      <>
        <button onClick={submit}>Function</button>
        <button onClick={() => save()}>Arrow</button>
      </>
    )
  }
  function Panel() {
    const view = machine(counter)
    return (
      <>
        <button onClick={view.send.add}>Next</button>
        <Reply ticket={view.data} />
      </>
    )
  }
  const stop = mount(document.body, () => <Panel />)
  try {
    const button = screen.getByRole("button", { name: "Function" })
    press("Function")
    press("Arrow")
    press("Next")
    press("Function")
    press("Arrow")
    release()
    await expect.poll(() => sent.length).toBe(4)
    expect(sent).toEqual(["function 1", "arrow 1", "function 2", "arrow 2"])
    expect(screen.getByRole("button", { name: "Function" })).toBe(button)
  } finally {
    stop()
  }
})

it("keeps a local function's receiver, arguments, recursion and calls to another handler", () => {
  const seen: unknown[] = []
  function Panel() {
    const view = machine(counter)
    function record(this: { name: string }, first: number, second: number) {
      seen.push([this.name, arguments.length, first + second, view.data])
    }
    function countdown(from: number): number {
      return from ? countdown(from - 1) : view.data
    }
    const climb = (from: number): number => (from < 3 ? climb(from + 1) : from + view.data)
    const parity = {
      even: (n: number): string => (n ? parity.odd(n - 1) : "even " + view.data),
      odd: (n: number): string => (n ? parity.even(n - 1) : "odd " + view.data),
    }
    function run() {
      record.call({ name: "form" }, 1, 2)
      seen.push(countdown(2), climb(0), parity.even(3))
    }
    return (
      <>
        <button onClick={view.send.add}>Next</button>
        <button onClick={run}>Run</button>
      </>
    )
  }
  const stop = mount(document.body, () => <Panel />)
  try {
    press("Run")
    press("Next")
    press("Run")
    expect(seen).toEqual([["form", 2, 3, 1], 1, 4, "odd 1", ["form", 2, 3, 2], 2, 5, "odd 2"])
  } finally {
    stop()
  }
})

it("keeps a function local to a guarded branch and leaves an unreactive function hoisted", () => {
  const seen: string[] = []
  function Panel() {
    const view = machine(counter)
    const label = title()
    function title() {
      return "Count"
    }
    if (view.data > 1) {
      function submit() {
        seen.push(label + " " + view.data)
      }
      return <button onClick={submit}>Submit</button>
    }
    return <button onClick={view.send.add}>Next</button>
  }
  const stop = mount(document.body, () => <Panel />)
  try {
    press("Next")
    press("Submit")
    expect(seen).toEqual(["Count 2"])
  } finally {
    stop()
  }
})

it("attaches a ref once with a key reused as a prop while its siblings change", () => {
  const seen: number[] = []
  function Show({ id, label }: { id: number; label: string }) {
    const attach = () => seen.push(id)
    return <output ref={attach}>{label}</output>
  }
  function Panel() {
    const view = machine(counter)
    const half = Math.floor(view.data / 2)
    return (
      <>
        <button onClick={view.send.add}>Next</button>
        <Show key={half} id={half} label={"Count " + view.data} />
      </>
    )
  }
  const stop = mount(document.body, () => <Panel />)
  try {
    press("Next")
    const output = screen.getByRole("status")
    press("Next")
    expect(screen.getByRole("status")).toBe(output)
    expect(output.textContent).toBe("Count 3")
    press("Next")
    expect(screen.getByRole("status")).not.toBe(output)
    expect(seen).toEqual([0, 1, 2])
  } finally {
    stop()
  }
})

const header = `import { machine, source } from "@understudy-build/fsm/dom"\n`
/** `«»` marks the expression a diagnostic must point at. */
function compiled(marked: string) {
  const at = marked.indexOf("«")
  const lines = marked.slice(0, at).split("\n")
  const code = header + marked.replace(/[«»]/g, "")
  return {
    run: () => lower(code, { file: "view.tsx" }),
    location: `view.tsx:${lines.length + 1}:${lines.at(-1)!.length + 1} `,
  }
}

it.each([
  [
    "a changing capture",
    `function View() { const view = machine(model); return <p ref={() => go(«view.data.id»)}/> }`,
    "This ref captures view.data.id,",
  ],
  [
    "a named callback's own capture",
    `function View() { const v = machine(model); const id = v.data
  const attach = () => go(«id»)
  return <p ref={attach}/> }`,
    "This ref captures id",
  ],
  [
    "a local function's own capture",
    `function View() { const v = machine(model)
  function attach() { go(«v.data») }
  return <p ref={attach}/> }`,
    "This ref captures v.data,",
  ],
  [
    "a list row's item",
    `function View() { const v = machine(model); return <ul>{v.data.map(row => <li key={row.id} ref={() => go(«row.id»)}/>)}</ul> }`,
    "This ref captures row.id,",
  ],
  [
    "a match arm's data",
    `function View() { const v = machine(model); return <>{v.match({ on: ({data}) => <p ref={() => go(«data»)}/> })}</> }`,
    "This ref captures data",
  ],
  [
    "a changing prop at its call site",
    `function View() { const v = source(store); return <Focus ticket={«v.ticket»}/> }
function Focus({ ticket }) { return <p ref={() => go(ticket.id)}/> }`,
    "A ref in Focus captures ticket, but v.ticket can change.*<Focus key={id} ticket={id} />",
  ],
  [
    "a prop passed through another component",
    `const Focus = ({ id }) => <p ref={() => go(id)}/>
const Frame = (props) => <Focus id={props.ticket}/>
function View() { const v = source(store); return <Frame ticket={«v»}/> }`,
    "A ref in Frame captures ticket",
  ],
  [
    "a key that differs from the captured prop",
    `const Focus = ({ ticket }) => <p ref={() => go(ticket.id)}/>
function View() { const v = source(store); return <Focus key={v.id} ticket={«v»}/> }`,
    "pass its ID instead",
  ],
])("points a ref diagnostic at %s", (_, source, message) => {
  const { run, location } = compiled(source)
  expect(run).toThrow(location)
  expect(run).toThrow(new RegExp(message))
})

it.each([
  [
    "a stable component prop",
    `function Focus({ id }) { return <p ref={() => go(id)}/> }
function View() { return <Focus id={1}/> }`,
  ],
  [
    "a prop whose callers are elsewhere",
    `export function Focus({ id }) { return <p ref={() => go(id)}/> }`,
  ],
  [
    "a changing prop the ref ignores",
    `function Focus({ id, label }) { return <p ref={() => go(id)}>{label}</p> }
function View() { const v = source(store); return <Focus key={v.id} id={v.id} label={v.name}/> }`,
  ],
  [
    "one field of a props object beside a changing prop",
    `function Focus(props) { return <p ref={() => go(props.ticket.id)}>{props.label}</p> }
function View() { const v = source(store); return <Focus ticket={first} label={v.name}/> }`,
  ],
  [
    "a capture that evaluation can skip",
    `function View({ fixed }) { const v = source(store); const id = fixed ?? v.id; return <p ref={() => go(id)}/> }`,
  ],
  [
    "a shadowed name",
    `function View() { const node = source(store); return <p ref={(node) => go(node)}>{node}</p> }`,
  ],
])("accepts a ref with %s", (_, source) => {
  expect(compiled(source).run).not.toThrow()
})

it.each([
  [
    "a use above the function",
    `function View({ id }) { const save = () => «submit»()
  function submit() { go(id) }
  return <p onClick={save}/> }`,
    "Move the declaration of submit above this use",
  ],
  [
    "a use above the const",
    `function View({ id }) { const save = () => «submit»()
  const submit = () => go(id)
  return <p onClick={save}/> }`,
    "Move the declaration of submit above this use",
  ],
  [
    "a reassigned function",
    `function View({ id }) { function submit() { go(id) }
  «submit» = other
  return <p onClick={submit}/> }`,
    "Keep submit fixed",
  ],
  [
    "a function shared between cases",
    `function View({ id, kind }) { switch (kind) {
  case "a": function submit() { go(id) } return <p/>
  default: return <p onClick={«submit»}/> } }`,
    "Declare submit before the switch",
  ],
  [
    "a callback outside a const",
    `function View({ id }) { let submit = () => go(«id»); return <p onClick={submit}/> }`,
    "declare const submit = \\(\\) => { … } in component setup and read id inside it",
  ],
])("gives a rewrite for %s", (_, source, message) => {
  const { run, location } = compiled(source)
  expect(run).toThrow(location)
  expect(run).toThrow(new RegExp(message))
})

it("traces a listener through a local function to its actor", () => {
  const code = `function View() { const v = machine(model); function submit() { v.send.save() }
  return <button onClick={submit}/> }`
  const source = code.indexOf("machine(")
  const { positions } = bindings(syntax(code, "view.tsx"), {
    resources: new Map([[source, "machine"]]),
    actors: new Map(),
  })
  expect(positions.get(code.indexOf("submit}"))).toMatchObject({
    kind: "listener",
    inputs: [{ source, path: ["send", "save"] }],
  })
})
