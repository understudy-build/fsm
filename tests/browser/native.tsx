/** @jsxImportSource @understudy-build/fsm/dom */
import { fireEvent, within } from "@testing-library/dom"
import * as f from "@understudy-build/fsm"
import { actor, deferred, machine, mount } from "@understudy-build/fsm/dom"
import { expect, it, vi } from "vitest"

it("preserves focus, selection and local edits when a focused row moves", () => {
  const title = f.machine(
    { state: "editing", data: "Notes" },
    {
      editing: f.on(f.data<string>, {
        edit: f.to("editing", (_, value: string) => (value ? value : f.refuse("required"))),
      }),
    },
  )
  const order = f.machine(
    { state: "open", data: ["A", "B", "C"] },
    {
      open: f.on(f.data<readonly string[]>, {
        rotate: f.stay((rows) => [...rows.slice(1), rows[0]!]),
      }),
    },
  )
  const session = f.actor(order)
  function Row({ id }: { id: string }) {
    const view = machine(title)
    return (
      <input
        aria-label={id}
        value={view.data}
        onInput={(e) => view.send.edit(e.currentTarget.value)}
      />
    )
  }
  function List() {
    const view = actor(session)
    return (
      <form>
        {view.data.map((id) => (
          <Row key={id} id={id} />
        ))}
      </form>
    )
  }
  const close = mount(document.body, () => <List />)
  try {
    const page = within(document.body)
    const field = page.getByRole<HTMLInputElement>("textbox", { name: "A" })
    field.focus()
    fireEvent.input(field, { target: { value: "" } })
    expect(field.value).toBe("Notes")
    field.value = "My notes"
    field.setSelectionRange(1, 4, "backward")
    fireEvent.input(field)
    session.view.send.rotate()
    expect(page.getAllByRole("textbox").at(-1)).toBe(field)
    expect(document.activeElement).toBe(field)
    expect([
      field.value,
      field.selectionStart,
      field.selectionEnd,
      field.selectionDirection,
    ]).toEqual(["My notes", 1, 4, "backward"])
  } finally {
    close()
    session.stop()
  }
})

it("publishes only the current 30,000 results while other controls stay live", async () => {
  const search = f.machine(
    { state: "open", data: "" },
    {
      open: f.on(f.data<string>, { edit: f.stay((_, value: string) => value) }),
    },
  )
  const player = f.machine("playing", { playing: { pause: "paused" }, paused: { play: "playing" } })
  const rows = Array.from({ length: 30_000 }, (_, i) => i)
  const started = Promise.withResolvers<void>()
  function results(term: string) {
    started.resolve()
    return rows.map((i) => term + i)
  }
  function Page() {
    const input = machine(search)
    const playback = machine(player)
    const term = deferred(input.data)
    const matches = term ? results(term) : []
    return (
      <>
        <input
          type="search"
          aria-label="Search"
          value={input.data}
          onInput={(e) => input.send.edit(e.currentTarget.value)}
        />
        <button onClick={playback.send.pause ?? playback.send.play}>{playback.state}</button>
        <ul aria-label="Results" aria-busy={input.data !== term}>
          {matches.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      </>
    )
  }
  const close = mount(document.body, () => <Page />)
  try {
    const page = within(document.body)
    const searchbox = page.getByRole<HTMLInputElement>("searchbox")
    const toggle = page.getByRole("button")
    const list = page.getByRole("list")
    const edit = (value: string) => fireEvent.input(searchbox, { target: { value } })
    edit("old")
    await started.promise
    fireEvent.click(toggle)
    expect(toggle.textContent).toBe("paused")
    edit("new")
    expect(searchbox.value).toBe("new")
    expect(list.getAttribute("aria-busy")).toBe("true")
    expect(list.childElementCount).toBe(0)
    await vi.waitFor(() => expect(list.getAttribute("aria-busy")).toBe("false"), {
      timeout: 10_000,
    })
    expect(list.childElementCount).toBe(rows.length)
    expect(list.firstElementChild?.textContent).toBe("new0")
    expect(list.lastElementChild?.textContent).toBe("new29999")
  } finally {
    close()
  }
}, 15_000)
