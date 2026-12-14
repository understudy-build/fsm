// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import { StrictMode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { DraftEditor, SharedDraftEditor } from "../examples/auto-save-react.js"
import { Editor, useRecovery } from "../examples/editor-react.js"
import { drafts } from "../examples/auto-save.js"
import { actor } from "../src/index.js"
import { draftWork } from "../examples/auto-save-http.js"
import { useMachine } from "../src/react.js"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function server() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const writes: { request: Request; reply: (status: number) => void }[] = []
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const request = new Request(new URL(url, "https://example.test"), init)
    return new Promise<Response>((resolve, reject) => {
      request.signal.throwIfAborted()
      request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true })
      writes.push({ request, reply: (status) => resolve(new Response(null, { status })) })
    })
  })
  return writes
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
    const { state, actions, children } = useRecovery(id, text)
    const { preview } = actions
    return (
      <>
        <output>{state._tag}</output>
        {children.draft && <p>{children.draft.state._tag}</p>}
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
  expect(writes).toHaveLength(1)
  expect(await writes[0]!.request.text()).toBe("Recovered text")
  expect(view.getByText("saving")).toBeDefined()
  await act(async () => writes[0]!.reply(204))
  expect(view.getByRole("status").textContent).toBe("closed")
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
  fireEvent.change(draft(), { target: { value: "Field notes" } })
  await advance(1000)
  click("Preview")
  expect(view.getByRole("article", { name: "Preview" }).textContent).toBe("Field notes")
  await advance(499)
  expect(writes).toHaveLength(0)
  await advance(1)
  expect(writes).toHaveLength(1)
  expect(await writes[0]!.request.text()).toBe("Field notes")
  click("Resume writing")
  expect(draft()).toHaveProperty("value", "Field notes")
  expect(writes[0]!.request.signal.aborted).toBe(false)
  click("Preview")
  click("Close")
  expect(writes[0]!.request.signal.aborted).toBe(true)
  click("Reopen")
  expect(draft()).toHaveProperty("value", "Original")
  expect(view.getByRole("status").textContent).toBe("idle")
  fireEvent.change(draft(), { target: { value: "New visit" } })
  await advance(1500)
  expect(await writes[1]!.request.text()).toBe("New visit")
  expect(writes[1]!.request.signal.aborted).toBe(false)
  view.unmount()
  expect(writes[1]!.request.signal.aborted).toBe(true)
})

it("debounces a PUT, queues the latest edit, and keeps text visible after saving", async () => {
  const { edit, writes, status, text } = editor()
  edit("A")
  expect(status()).toBe("Unsaved changes")
  await advance(1499)
  expect(writes).toHaveLength(0)
  await advance(1)
  expect(status()).toBe("Saving…")
  const first = writes[0]!
  expect(first.request.method).toBe("PUT")
  expect(first.request.url).toBe("https://example.test/api/documents/a%2Fb/draft")
  expect(await first.request.text()).toBe("A")
  edit("B")
  edit("C")
  expect(status()).toBe("Saving… New edit queued")
  expect(first.request.signal.aborted).toBe(false)
  expect(writes).toHaveLength(1)
  await act(async () => first.reply(204))
  expect(await writes[1]!.request.text()).toBe("C")
  await act(async () => writes[1]!.reply(204))
  expect(status()).toBe("Saved")
  expect(text()).toHaveProperty("value", "C")
})

it("offers retry for an HTTP error and preserves an empty queued draft", async () => {
  const { edit, writes, status, retry } = editor()
  edit("A")
  await advance(1500)
  edit("")
  await act(async () => writes[0]!.reply(503))
  expect(status()).toBe("Save failed")
  retry()
  expect(await writes[1]!.request.text()).toBe("")
  await act(async () => writes[1]!.reply(204))
  expect(status()).toBe("Saved")
})

it("aborts the fetch on a document switch or unmount and discards queued edits", async () => {
  const { edit, writes, status, text, switchTo, close } = editor()
  edit("A")
  await advance(1500)
  edit("B")
  switchTo("other")
  expect(writes[0]!.request.signal.aborted).toBe(true)
  expect(text()).toHaveProperty("value", "other")
  expect(status()).toBe("Saved")
  edit("C")
  await advance(1500)
  expect(writes).toHaveLength(2)
  expect(writes[1]!.request.url).toBe("https://example.test/api/documents/other/draft")
  close()
  expect(writes[1]!.request.signal.aborted).toBe(true)
})

it("a rerender updates the next save handler without restarting the debounce", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const saved: string[] = []
  function Editor({ prefix }: { prefix: string }) {
    const { state, actions } = useMachine(drafts, {
      key: "notes",
      tasks: {
        async save({ current }) {
          saved.push(prefix + current)
        },
      },
    })
    return <button onClick={() => actions.edit({ draft: "A" })}>{state._tag}</button>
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
  expect(view.getByRole("button", { name: "idle" })).toBeDefined()
})

it.each(["pause", "continue"] as const)(
  "lets the document owner %s the queue when its view closes",
  async (policy) => {
    const writes = server()
    const session = actor(drafts, { tasks: draftWork("notes") })
    if (policy === "continue") session.start()
    const open = () => render(<SharedDraftEditor session={session} initialText="original" />)

    const first = open()
    const edit = (value: string) => fireEvent.change(first.getByRole("textbox"), { target: { value } })
    edit("A")
    await advance(1500)
    edit("B")
    first.unmount()
    expect(writes[0]!.request.signal.aborted).toBe(false)
    await act(async () => writes[0]!.reply(204))
    expect(writes).toHaveLength(policy === "continue" ? 2 : 1)

    const reopened = open()
    expect(reopened.getByRole("textbox")).toHaveProperty("value", "B")
    expect(reopened.getByRole("status").textContent).toBe("Saving…")
    expect(writes).toHaveLength(2)
    expect(await writes[1]!.request.text()).toBe("B")
    reopened.unmount()
    session.stop()
    expect(writes[1]!.request.signal.aborted).toBe(true)
  },
)

it("runs a started document's debounce after the view closes and restores a failed draft", async () => {
  const writes = server()
  const session = actor(drafts, { tasks: draftWork("notes") }).start()
  const open = () => render(<SharedDraftEditor session={session} initialText="original" />)
  const first = open()
  fireEvent.change(first.getByRole("textbox"), { target: { value: "offline" } })
  first.unmount()
  await advance(1500)
  expect(await writes[0]!.request.text()).toBe("offline")
  await act(async () => writes[0]!.reply(503))

  const reopened = open()
  expect(reopened.getByRole("textbox")).toHaveProperty("value", "offline")
  fireEvent.click(reopened.getByRole("button", { name: "Retry" }))
  expect(await writes[1]!.request.text()).toBe("offline")
  await act(async () => writes[1]!.reply(204))
  expect(reopened.getByRole("status").textContent).toBe("Saved")
  reopened.unmount()
  session.stop()
})
