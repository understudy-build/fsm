// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { StrictMode } from "react"
import { afterEach, expect, test, vi } from "vitest"

import * as f from "../src/index.js"
import { explain, record, type Recording } from "../src/inspect.js"
import { useMachine } from "../src/react.js"
import { reproduce } from "../src/verify.js"

const form = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: f.on(f.data<{ title: string }>, {
      edit: f.stay(),
      submit: [f.to("saving", ({ title }) => title || f.skip), f.stay(() => f.refuse("No title"))],
    }),
    saving: f.on(f.data<string>, {
      save: f.task({ done: "saved", fail: f.to("draft", (title) => ({ title })) }),
    }),
    saved: {},
  },
)
type View = f.ViewOf<typeof form>

afterEach(cleanup)
afterEach(() => vi.unstubAllEnvs())

function open(options: { persist?: object } = {}) {
  const seen: { view?: View; submit?: () => object } = {}
  let settle = () => {}
  function Form() {
    const view = useMachine(form, {
      tasks: { save: () => new Promise<void>((resolve) => (settle = resolve)) },
      ...(options as {}),
    })
    seen.view = view
    if (view.state !== "draft") return <output>{view.state}</output>
    seen.submit ??= view.send.submit
    return (
      <>
        <input
          aria-label="Title"
          value={view.data.title}
          onChange={(event) => view.send.edit({ title: event.currentTarget.value })}
        />
        <button onClick={() => view.send.submit()}>Save</button>
      </>
    )
  }
  const page = render(
    <StrictMode>
      <Form />
    </StrictMode>,
  )
  const title = screen.getByRole("textbox", { name: "Title" })
  return {
    seen,
    page,
    settle: () => act(async () => settle()),
    type: (value: string) => fireEvent.change(title, { target: { value } }),
    save: () => fireEvent.click(screen.getByRole("button", { name: "Save" })),
  }
}

test("a component answers through the view it renders, without an actor in sight", async () => {
  const { seen, type, save, settle, page } = open()
  save()
  type("Notes")
  expect(explain(seen.view!, "submit")).toMatch(
    '"submit" would be accepted: draft → saving "Notes", starts save.',
  )
  save()
  expect(explain(seen.view!)).toMatch(/submit +refused: "No title"/)
  expect(explain(seen.view!)).toMatch(/edit { title: "Notes" } +stays in draft: title "" → "Notes"/)
  expect(explain(seen.submit!())).toMatch(
    'Dropped: it was sent from an earlier draft, which "submit" had ended',
  )
  await settle()
  expect(explain(seen.view!)).toMatch(/^saved for \d+ ms/)
  const tape = JSON.parse(JSON.stringify(record(seen.view!))) as Recording
  expect(reproduce(form, tape)).toMatchObject({ status: "same" })
  page.unmount()
  await act(async () => {})
  expect(explain(seen.view!)).toMatch(/^saved, stopped/)
})

test("a production component records itself through persist", async () => {
  vi.stubEnv("NODE_ENV", "production")
  let tape: ReturnType<typeof record> | undefined
  const attach = (app: object) => (tape = record(app)).stop
  const { type, save, settle } = open({ persist: { key: "form", attach } })
  type("Notes")
  save()
  await settle()
  expect(reproduce(form, JSON.parse(JSON.stringify(tape)))).toMatchObject({ status: "same" })
  expect(tape!.steps.map(({ state }) => state)).toEqual(["draft", "saving", "saved"])
})
