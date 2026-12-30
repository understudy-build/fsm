// @vitest-environment happy-dom
/** @jsxImportSource @understudy-build/fsm/dom */
import { fireEvent, screen } from "@testing-library/dom"
import * as f from "@understudy-build/fsm"
import * as dom from "@understudy-build/fsm/dom"
import { machine as local } from "@understudy-build/fsm/dom"
import { expect, it } from "vitest"

import { lower } from "../src/compiler/lower.js"

const tally = f.machine("empty", {
  empty: { start: f.to("counting", () => 1) },
  counting: f.on(f.data<number>, {
    add: f.to("counting", (count) => count + 1),
    finish: "finished",
  }),
  finished: { reset: "empty" },
})

it("keeps a narrowed state live through a guard and switch, including re-entry", () => {
  function Counter() {
    const view = dom.machine(tally)
    if (view.state === "empty") return <button onClick={view.send.start}>Start</button>
    switch (view.state) {
      case "counting": {
        const { send, data } = view
        const title = "Count " + data
        return (
          <>
            <button onClick={send.add}>{title}</button>
            <button onClick={send.finish}>Finish</button>
          </>
        )
      }
      case "finished":
        return <button onClick={view.send.reset}>Reset</button>
    }
  }

  const stop = dom.mount(document.body, () => <Counter />)
  const button = (name: string) => screen.getByRole("button", { name })
  try {
    fireEvent.click(button("Start"))
    const count = button("Count 1")
    fireEvent.click(count)
    fireEvent.click(count)
    expect(button("Count 3")).toBe(count)
    fireEvent.click(button("Finish"))
    expect(count.isConnected).toBe(false)
    fireEvent.click(button("Reset"))
    expect(button("Start")).toBeDefined()
  } finally {
    stop()
  }
})

it("preserves shorthand property names and resolves a shadowed import and value lexically", () => {
  function Panel() {
    const view = local(tally)
    const { state, send } = view
    const model = { state }
    const title = [model].map(({ state }) => state.toUpperCase()).join()
    const label = ((local: (state: string) => string) => local(title))((s) => "Visit " + s)
    return <button onClick={() => (send.start ?? send.finish)?.()}>{label}</button>
  }
  const stop = dom.mount(document.body, () => <Panel />)
  try {
    const node = screen.getByRole("button", { name: "Visit EMPTY" })
    fireEvent.click(node)
    fireEvent.click(node)
    expect(screen.getByRole("button", { name: "Visit FINISHED" })).toBe(node)
  } finally {
    stop()
  }
})

it("keeps a fixed setup prop independent of changing sibling props through aliases", () => {
  function Running(props: { initial: number; label: string }) {
    const input = props
    const { initial } = input
    const view = dom.machine(tally, { initial: { state: "counting", data: initial } })
    return (
      <output>
        {input.label} {view.state === "counting" ? view.data : 0}
      </output>
    )
  }
  function Panel() {
    const view = local(tally)
    return (
      <>
        <button onClick={() => view.send.start?.()}>Start</button>
        <Running initial={42} label={view.state} />
      </>
    )
  }
  const stop = dom.mount(document.body, () => <Panel />)
  try {
    const status = screen.getByRole("status")
    expect(status.textContent).toBe("empty 42")
    fireEvent.click(screen.getByRole("button", { name: "Start" }))
    expect(status.textContent).toBe("counting 42")
  } finally {
    stop()
  }
})

it("retains live props in a factory's returned methods and local conditional JSX", () => {
  function labels(prefix: string) {
    return {
      Label({ value }: { value: string }) {
        const name = value !== "empty" && (
          <output>
            {prefix} {value}
          </output>
        )
        return <section>{name}</section>
      },
    }
  }
  const first = labels("First")
  const second = labels("Second")
  function Panel() {
    const view = dom.machine(tally)
    return (
      <>
        <button onClick={() => (view.send.start ?? view.send.finish)?.()}>Next</button>
        <first.Label value={view.state} />
        <second.Label value={view.state} />
      </>
    )
  }
  const stop = dom.mount(document.body, () => <Panel />)
  try {
    expect(screen.queryAllByRole("status")).toHaveLength(0)
    const next = screen.getByRole("button")
    fireEvent.click(next)
    const labels = screen.getAllByRole("status")
    expect(labels.map((el) => el.textContent)).toEqual(["First counting", "Second counting"])
    fireEvent.click(next)
    expect(labels.map((el) => el.textContent)).toEqual(["First finished", "Second finished"])
  } finally {
    stop()
  }
})

it.each([
  ["const Tag = source(tags); return <Tag/>", "stable component"],
  ["let view = machine(model)", "Bind machine to a const"],
  ["const result = source(...stores)", "resource inputs explicitly"],
  ["const view = machine(model); let value = view.state", "directly in JSX"],
  ["const {send:{go}} = machine(model)", "simple view fields"],
  ["return <input {...props}/>", "attributes explicitly"],
  ["return <ul>{rows.map(row=><li>{row}</li>)}</ul>", "stable key"],
  ["return <ul>{rows.map(row=><>{row}</>)}</ul>", "Use <Fragment key"],
  ["return <Card key />", "string or number key"],
  [
    "const v = machine(model); return <ul>{v.data.map(row=><li key={v.state + row.id}>{row.name}</li>)}</ul>",
    "key from the row",
  ],
])("pinpoints an unsupported expression in original TSX: %s", (source, message) => {
  const input = `import { machine, source } from "@understudy-build/fsm/dom"
function View() {
  ${source}
  return <section/>
}`
  expect(() => lower(input, { file: "view.tsx" })).toThrow(
    new RegExp("view.tsx:3:.*" + message + "[\\s\\S]*> 3"),
  )
})

it("shares an inert tree without reusing DOM owned by another mount", () => {
  function Article() {
    return (
      <article class="recipe" aria-label="Salt &amp; pepper">
        <header data-kind="card">
          <h2>Salt &amp; pepper</h2>
          <p>Season to taste</p>
        </header>
      </article>
    )
  }
  const first = dom.mount(document.body, () => <Article />)
  const heading = screen.getByRole("heading", { name: "Salt & pepper" })
  const card = screen.getByRole("article", { name: "Salt & pepper" })
  expect(card.className).toBe("recipe")
  expect(heading.parentElement?.dataset.kind).toBe("card")
  card.className = "changed"
  heading.textContent = "Changed"
  const second = dom.mount(document.body, () => <Article />)
  try {
    expect(screen.getByRole("heading", { name: "Salt & pepper" })).not.toBe(heading)
    first()
    expect(screen.getByRole("article").className).toBe("recipe")
    expect(screen.getByRole("heading", { name: "Salt & pepper" })).toBeDefined()
  } finally {
    first()
    second()
  }
})
