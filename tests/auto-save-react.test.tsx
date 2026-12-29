// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import { HttpResponse } from "msw/http"
import { StrictMode } from "react"
import { afterEach, expect, it, vi } from "vitest"

import { draftWork } from "../examples/auto-save-http.js"
import { DraftEditor, SharedDraftEditor } from "../examples/auto-save-react.js"
import { drafts } from "../examples/auto-save.js"
import { Editor, useRecovery } from "../examples/editor-react.js"
import { actor } from "../src/index.js"
import { useMachine } from "../src/react.js"
import { endpoint, network, type Call } from "./network/server.js"

network()

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function server() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  return endpoint("put", "/api/documents/:id/draft")
}

// happy-dom's `fetch` throws an uncaught error after a 204, so a save answers 200 here.
const reply = (call: Call, status: 200 | 503) => call.reply(new HttpResponse(null, { status }))

/** Testing Library's own `waitFor` hangs on the faked `setTimeout`. */
async function until(check: () => void) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false)
  try {
    await vi.waitFor(check)
  } finally {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  }
}

function editor() {
  const writes = server()
  const document = (id: string) => (
    <StrictMode>
      <DraftEditor id={id} initialText={id} />
    </StrictMode>
  )
  const view = render(document("a/b"))
  const text = () => view.getByRole("textbox", { name: "Draft" })
  return {
    writes,
    text,
    edit: (value: string) => fireEvent.change(text(), { target: { value } }),
    status: () => view.getByRole("status").textContent,
    retry: () => fireEvent.click(view.getByRole("button", { name: "Retry" })),
    switchTo: (id: string) => view.rerender(document(id)),
    close: view.unmount,
  }
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

it("runs a recovered draft as a child of useMachine and closes after it saves", async () => {
  const writes = server()
  function Recovery({ id, text }: { id: string; text: string }) {
    const { state, send, children } = useRecovery(id, text)
    const { preview } = send
    return (
      <>
        <output>{state}</output>
        {children.draft && <p>{children.draft.state}</p>}
        {preview && <button onClick={() => preview()}>Preview</button>}
      </>
    )
  }
  const view = render(
    <StrictMode>
      <Recovery id="notes" text="Recovered text" />
    </StrictMode>,
  )
  await advance(1000)
  fireEvent.click(view.getByRole("button", { name: "Preview" }))
  expect(view.getByRole("status").textContent).toBe("preview")
  await advance(500)
  expect(view.getByText("saving")).toBeDefined()
  const write = await writes.call(0)
  expect(write.text).toBe("Recovered text")
  reply(write, 200)
  await until(() => expect(view.getByRole("status").textContent).toBe("closed"))
  expect(writes.calls).toHaveLength(1)
  expect(view.queryByText("saving")).toBeNull()
})

it("keeps the draft across preview and aborts pending saves on close and unmount", async () => {
  const writes = server()
  const view = render(
    <StrictMode>
      <Editor id="notes" initialText="Original" />
    </StrictMode>,
  )
  const click = (name: string) => fireEvent.click(view.getByRole("button", { name }))
  const draft = () => view.getByRole("textbox", { name: "Draft" })
  const status = () => view.getByRole("status").textContent
  fireEvent.change(draft(), { target: { value: "Field notes" } })
  await advance(1000)
  click("Preview")
  expect(view.getByRole("article", { name: "Preview" }).textContent).toBe("Field notes")
  await advance(499)
  expect(status()).toBe("editing")
  await advance(1)
  expect(status()).toBe("saving")
  const first = await writes.call(0)
  expect(first.text).toBe("Field notes")
  click("Resume writing")
  expect(draft()).toHaveProperty("value", "Field notes")
  expect(first.signal.aborted).toBe(false)
  click("Preview")
  click("Close")
  await until(() => expect(first.signal.aborted).toBe(true))
  click("Reopen")
  expect(draft()).toHaveProperty("value", "Original")
  expect(status()).toBe("idle")
  fireEvent.change(draft(), { target: { value: "New visit" } })
  await advance(1500)
  const second = await writes.call(1)
  expect(second.text).toBe("New visit")
  expect(second.signal.aborted).toBe(false)
  view.unmount()
  await until(() => expect(second.signal.aborted).toBe(true))
})

it("debounces a PUT, queues the latest edit, and keeps text visible after saving", async () => {
  const { edit, writes, status, text } = editor()
  edit("A")
  expect(status()).toBe("Unsaved changes")
  await advance(1499)
  expect(status()).toBe("Unsaved changes")
  await advance(1)
  expect(status()).toBe("Saving…")
  const first = await writes.call(0)
  expect(first.url.pathname).toBe("/api/documents/a%2Fb/draft")
  expect(first.text).toBe("A")
  edit("B")
  edit("C")
  expect(status()).toBe("Saving… New edit queued")
  expect(first.signal.aborted).toBe(false)
  expect(writes.calls).toHaveLength(1)
  reply(first, 200)
  const second = await writes.call(1)
  expect(second.text).toBe("C")
  reply(second, 200)
  await until(() => expect(status()).toBe("Saved"))
  expect(text()).toHaveProperty("value", "C")
})

it("offers retry for an HTTP error and preserves an empty queued draft", async () => {
  const { edit, writes, status, retry } = editor()
  edit("A")
  await advance(1500)
  edit("")
  reply(await writes.call(0), 503)
  await until(() => expect(status()).toBe("Save failed"))
  retry()
  const second = await writes.call(1)
  expect(second.text).toBe("")
  reply(second, 200)
  await until(() => expect(status()).toBe("Saved"))
})

it("aborts the fetch on a document switch or unmount and discards queued edits", async () => {
  const { edit, writes, status, text, switchTo, close } = editor()
  edit("A")
  await advance(1500)
  const first = await writes.call(0)
  edit("B")
  switchTo("other")
  await until(() => expect(first.signal.aborted).toBe(true))
  expect(text()).toHaveProperty("value", "other")
  expect(status()).toBe("Saved")
  edit("C")
  await advance(1500)
  const second = await writes.call(1)
  expect(second.url.pathname).toBe("/api/documents/other/draft")
  expect(second.text).toBe("C")
  close()
  await until(() => expect(second.signal.aborted).toBe(true))
  expect(writes.calls).toHaveLength(2)
})

it("a rerender updates the next save handler without restarting the debounce", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const saved: string[] = []
  function Editor({ prefix }: { prefix: string }) {
    const { state, send } = useMachine(drafts, {
      key: "notes",
      tasks: {
        async save(current) {
          saved.push(prefix + current)
        },
      },
    })
    return <button onClick={() => send.edit({ draft: "A" })}>{state}</button>
  }
  const screen = (prefix: string) => (
    <StrictMode>
      <Editor prefix={prefix} />
    </StrictMode>
  )
  const view = render(screen("old"))
  fireEvent.click(view.getByRole("button", { name: "idle" }))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
  view.rerender(screen("new"))
  expect(view.getByRole("button", { name: "editing" })).toBeDefined()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500)
  })
  expect(saved).toEqual(["newA"])
  expect(view.getByRole("button", { name: "saved" })).toBeDefined()
})

it.each(["pause", "continue"] as const)(
  "lets the document owner %s the queue when its view closes",
  async (policy) => {
    const writes = server()
    const session = actor(drafts, {
      tasks: draftWork("notes"),
      run: policy === "pause" ? "observed" : undefined,
    })
    const open = () => render(<SharedDraftEditor session={session} initialText="original" />)

    const first = open()
    const edit = (value: string) =>
      fireEvent.change(first.getByRole("textbox"), { target: { value } })
    edit("A")
    await advance(1500)
    const write = await writes.call(0)
    edit("B")
    first.unmount()
    expect(write.signal.aborted).toBe(false)
    reply(write, 200)
    await until(() => expect(session.get()).toEqual({ state: "saving", data: { current: "B" } }))
    if (policy === "continue") await writes.call(1)
    else expect(writes.calls).toHaveLength(1)

    const reopened = open()
    expect(reopened.getByRole("textbox")).toHaveProperty("value", "B")
    expect(reopened.getByRole("status").textContent).toBe("Saving…")
    const next = await writes.call(1)
    expect(next.text).toBe("B")
    reopened.unmount()
    session.stop()
    await until(() => expect(next.signal.aborted).toBe(true))
    expect(writes.calls).toHaveLength(2)
  },
)

it("runs a document's debounce after the view closes and restores a failed draft", async () => {
  const writes = server()
  const session = actor(drafts, { tasks: draftWork("notes") })
  const open = () => render(<SharedDraftEditor session={session} initialText="original" />)
  const first = open()
  fireEvent.change(first.getByRole("textbox"), { target: { value: "offline" } })
  first.unmount()
  await advance(1500)
  const write = await writes.call(0)
  expect(write.text).toBe("offline")
  reply(write, 503)
  await until(() => expect(session.get().state).toBe("failed"))

  const reopened = open()
  expect(reopened.getByRole("textbox")).toHaveProperty("value", "offline")
  fireEvent.click(reopened.getByRole("button", { name: "Retry" }))
  const retried = await writes.call(1)
  expect(retried.text).toBe("offline")
  reply(retried, 200)
  await until(() => expect(reopened.getByRole("status").textContent).toBe("Saved"))
  reopened.unmount()

  const again = open()
  expect(again.getByRole("textbox")).toHaveProperty("value", "offline")
  expect(again.getByRole("status").textContent).toBe("Saved")
  again.unmount()
  session.stop()
})
