// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import * as f from "../src/index.js"
import { useMachine } from "../src/react.js"

const post = f.machine(
  "draft",
  { title: "" },
  {
    draft: f.state<{ title: string }>()({
      edit: f.stay((_, title: string) => ({ title })),
      submit: f.to("saving", ({ title }) => title || f.refuse("missing title")),
    }),
    saving: f.state<string>()({ save: f.task({ done: "saved", fail: "failed" }) }),
    saved: {},
    failed: {},
  },
)
type Save = f.TaskOf<typeof post, "save">

function Post({ save, onSaved }: { save: Save; onSaved: () => void }) {
  const [error, setError] = useState("")
  const view = useMachine(post, { tasks: { save } })
  if (view.is("draft")) {
    const { data, send } = view
    async function submit() {
      const step = send.submit()
      if (step.status === "refused") return setError(step.reason)
      const save = await step.tasks.save
      if (save.status === "done") onSaved()
    }
    return (
      <>
        <label>
          Title
          <input value={data.title} onChange={(event) => send.edit(event.currentTarget.value)} />
        </label>
        <button onClick={submit}>Save</button>
        <p role="alert">{error}</p>
      </>
    )
  }
  return <p role="status">{view.state}</p>
}

function open(save: Save) {
  const onSaved = vi.fn()
  render(<Post save={save} onSaved={onSaved} />)
  return { onSaved }
}
const press = () => fireEvent.click(screen.getByRole("button", { name: "Save" }))
const type = (value: string) => fireEvent.change(screen.getByLabelText("Title"), { target: { value } })

afterEach(() => document.body.replaceChildren())

it("shows a refusal at once, then saves the typed title and tells the caller", async () => {
  const titles: string[] = []
  const { onSaved } = open(async (title) => {
    titles.push(title)
  })
  press()
  expect(screen.getByRole("alert").textContent).toBe("missing title")
  type("Field notes")
  press()
  expect(screen.getByRole("status").textContent).toBe("saving")
  await vi.waitFor(() => expect(screen.getByRole("status").textContent).toBe("saved"))
  expect(titles).toEqual(["Field notes"])
  expect(onSaved).toHaveBeenCalledOnce()
})

it("shows a failed save without telling the caller it was saved", async () => {
  const { onSaved } = open(() => Promise.reject(Error("offline")))
  type("Field notes")
  press()
  await vi.waitFor(() => expect(screen.getByRole("status").textContent).toBe("failed"))
  expect(onSaved).not.toHaveBeenCalled()
})
