// @vitest-environment happy-dom
/** @jsxImportSource @understudy-build/fsm/dom */
import { QueryClient } from "@tanstack/query-core"
import { fireEvent, screen, within } from "@testing-library/dom"
import * as f from "@understudy-build/fsm"
import { actor, machine, mount, source } from "@understudy-build/fsm/dom"
import { query } from "@understudy-build/fsm/query"
import { afterEach, expect, it, vi } from "vitest"

import { documents, type Store } from "../examples/auto-save-dom.js"
import { SavedDocument } from "../examples/draft-preview.js"
import { Results } from "../examples/results-dom.js"
import { blocks } from "../examples/results.js"
import { Search } from "../examples/search-dom.js"
import { searchBox } from "../examples/search.js"
import { VideoPlayer } from "../examples/video-dom.js"

const disposals: (() => void)[] = []
function show(render: () => Node) {
  const close = mount(document.body, render)
  disposals.push(close)
  return close
}
afterEach(() => {
  for (const stop of disposals.splice(0).reverse()) stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const counter = f.machine(
  { state: "active", data: 0 },
  {
    active: f.on(f.data<number>, {
      increment: f.to("active", (n, payload: void) => (payload === undefined ? n + 1 : -1)),
    }),
  },
)
function Counter() {
  const { data, send } = machine(counter)
  return <button onClick={send.increment}>{data}</button>
}

it("renews direct actions without rebuilding the button", () => {
  show(() => <Counter />)
  const button = screen.getByRole("button", { name: "0" })
  fireEvent.click(button)
  fireEvent.click(button)
  expect(screen.getByRole("button", { name: "2" })).toBe(button)
})

it("borrows a visit, keeps its old callbacks stale and releases the listener", () => {
  const app = f.actor(counter)
  let delayed: typeof app.view.send.increment | undefined
  function Visit() {
    const view = actor(app)
    return (
      <div>
        {view.match({
          active: ({ data, send }) => (
            <button
              onClick={() => {
                delayed = send.increment
                send.increment()
              }}
            >
              {data}
            </button>
          ),
        })}
      </div>
    )
  }
  const close = show(() => <Visit />)
  const button = screen.getByRole("button")
  fireEvent.click(button)
  expect(delayed!().status).toBe("stale")
  fireEvent.click(button)
  expect(screen.getByRole("button", { name: "2" })).toBe(button)
  close()
  fireEvent.click(button)
  expect(app.view.data).toBe(2)
  app.view.send.increment()
  expect(app.view.data).toBe(3)
  expect(button.textContent).toBe("2")
  app.stop()
})

function storage(account: string): Store {
  return {
    account,
    async read(id, signal) {
      const response = await fetch(`/api/${account}/documents/${encodeURIComponent(id)}/draft`, {
        signal,
      })
      if (!response.ok) throw new Error("Cannot load document")
      return response.text()
    },
    async write(id, { text, signal }) {
      const response = await fetch(`/api/${account}/documents/${encodeURIComponent(id)}/draft`, {
        method: "PUT",
        body: text,
        signal,
      })
      if (!response.ok) throw new Error("Cannot save document")
    },
  }
}

function server(cached?: string) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  })
  client.mount()
  disposals.push(() => {
    client.unmount()
    client.clear()
  })
  const id = "a/b"
  const store = storage("work")
  const { Editor, Preview } = documents({ client, store })
  const key = ["draft", store.account, id]
  if (cached !== undefined) client.setQueryData(key, cached)
  const requests: { request: Request; reply: (body: string, status?: number) => Promise<void> }[] =
    []
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const request = new Request(new URL(url, "https://example.test"), init)
    return new Promise<Response>((resolve, reject) => {
      request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true })
      requests.push({
        request,
        async reply(body, status = 200) {
          resolve(new Response(body, { status }))
          await vi.advanceTimersByTimeAsync(0)
        },
      })
    })
  })
  const editor = () => show(() => <Editor id={id} />)
  const preview = () => show(() => <Preview id={id} />)
  const draft = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Draft" })
  const saved = () => screen.getByRole("status", { name: "Saved document" })
  const edit = (value: string) => fireEvent.input(draft(), { target: { value } })
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }))
  return {
    Editor,
    Preview,
    store,
    editor,
    preview,
    draft,
    edit,
    requests,
    saved,
    click,
    client,
    key,
  }
}

it("shares reads within each account and keeps saves and refreshes in that account", async () => {
  const { client, requests } = server()
  const work = documents({ client, store: storage("work") })
  const home = documents({ client, store: storage("home") })
  const close = show(() => (
    <>
      <section aria-label="Work">
        <work.Editor id="notes" />
        <work.Preview id="notes" />
      </section>
      <section aria-label="Home">
        <home.Editor id="notes" />
        <home.Preview id="notes" />
      </section>
    </>
  ))
  const office = within(screen.getByRole("region", { name: "Work" }))
  const personal = within(screen.getByRole("region", { name: "Home" }))
  expect(requests.map(({ request }) => new URL(request.url).pathname)).toEqual([
    "/api/work/documents/notes/draft",
    "/api/home/documents/notes/draft",
  ])
  await requests[0]!.reply("Budget")
  await requests[1]!.reply("Recipes")
  fireEvent.input(office.getByRole("textbox"), { target: { value: "Forecast" } })
  await vi.advanceTimersByTimeAsync(1500)
  expect(requests[2]!.request.method).toBe("PUT")
  expect(requests[2]!.request.url).toBe(requests[0]!.request.url)
  expect(await requests[2]!.request.text()).toBe("Forecast")
  await requests[2]!.reply("")
  expect(requests[3]!.request.url).toBe(requests[0]!.request.url)
  await requests[3]!.reply("Confirmed")
  expect(office.getByRole("status", { name: "Saved document" }).textContent).toBe("Confirmed")
  expect(personal.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Recipes")
  expect(personal.getByRole("status", { name: "Saved document" }).textContent).toBe("Recipes")
  expect(requests).toHaveLength(4)
  close()
  expect(
    client
      .getQueryCache()
      .getAll()
      .map((entry) => entry.getObserversCount()),
  ).toEqual([0, 0])
})

it("keeps a borrowed draft alive across navigation until the document closes", async () => {
  const { client, store, requests, edit, draft, preview, saved } = server("Original")
  const note = documents({ client, store }).open("a/b")
  disposals.push(note.close)
  preview()
  const leave = show(() => <note.Editor />)
  edit("Unsent")
  leave()
  expect(screen.queryByRole("textbox")).toBeNull()
  await vi.advanceTimersByTimeAsync(1500)
  expect(await requests[0]!.request.text()).toBe("Unsent")
  await requests[0]!.reply("")
  await requests[1]!.reply("Confirmed")
  expect(saved().textContent).toBe("Confirmed")
  const hide = show(() => <note.Editor />)
  expect(draft().value).toBe("Confirmed")
  edit("Cancelled")
  hide()
  note.close()
  await vi.advanceTimersByTimeAsync(1500)
  expect(requests).toHaveLength(2)
})

it("shares an initial GET, releases one observer, retries errors and aborts the last refetch", async () => {
  const { editor, preview, requests, draft, saved, click, client, key } = server()
  const close = editor()
  const leave = preview()
  expect(screen.getByText("Loading document…")).toBeDefined()
  expect(requests).toHaveLength(1)
  expect(requests[0]!.request.url).toBe("https://example.test/api/work/documents/a%2Fb/draft")
  leave()
  expect(requests[0]!.request.signal.aborted).toBe(false)
  await requests[0]!.reply("", 503)
  click("Retry load")
  await requests[1]!.reply("Initial")
  expect(draft().value).toBe("Initial")
  const again = preview()
  expect(saved().textContent).toBe("Initial")
  expect(requests).toHaveLength(2)
  click("Refresh")
  close()
  expect(requests[2]!.request.signal.aborted).toBe(false)
  again()
  expect(requests[2]!.request.signal.aborted).toBe(true)
  expect(client.getQueryCache().find({ queryKey: key })?.getObserversCount()).toBe(0)
})

it("keeps the selection on re-entry and protects drafts during refresh, queued saves and retry", async () => {
  const { editor, preview, requests, draft, saved, edit, click } = server("ABC")
  const close = editor()
  preview()
  expect(requests).toHaveLength(0)
  const input = draft()
  input.focus()
  edit("Two words")
  expect(screen.getByText("2 words")).toBeDefined()
  edit("ABCD")
  expect(screen.getByText("1 word")).toBeDefined()
  input.value = "AxBCD"
  input.setSelectionRange(2, 3, "backward")
  fireEvent.input(input)
  expect(draft()).toBe(input)
  expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([
    2,
    3,
    "backward",
  ])
  click("Refresh")
  expect(saved().getAttribute("aria-busy")).toBe("true")
  await requests[0]!.reply("External")
  expect(saved().textContent).toBe("External")
  expect(input.value).toBe("AxBCD")
  await vi.advanceTimersByTimeAsync(1500)
  expect(requests[1]!.request.method).toBe("PUT")
  expect(await requests[1]!.request.text()).toBe("AxBCD")
  edit("B")
  edit("")
  expect(screen.getByText("Saving… New edit queued")).toBeDefined()
  await requests[1]!.reply("")
  expect(saved().textContent).toBe("AxBCD")
  expect(requests[2]!.request.method).toBe("GET")
  expect(await requests[3]!.request.text()).toBe("")
  await requests[2]!.reply("AxBCD")
  await requests[3]!.reply("", 500)
  expect(input.value).toBe("")
  click("Retry save")
  expect(await requests[4]!.request.text()).toBe("")
  await requests[4]!.reply("")
  expect(saved().textContent).toBe("")
  await requests[5]!.reply("Canonical")
  expect(input.value).toBe("Canonical")
  edit("cancel me")
  await vi.advanceTimersByTimeAsync(1500)
  close()
  expect(requests[6]!.request.signal.aborted).toBe(true)
})

it("updates loading progress across re-entry and lets the owner keep searching", async () => {
  const answers: Array<
    ReturnType<typeof Promise.withResolvers<string[]>> & {
      signal: AbortSignal
      progress: (n: number) => void
    }
  > = []
  const session = searchBox(
    (_, options) => {
      const result = { ...Promise.withResolvers<string[]>(), ...options }
      answers.push(result)
      return result.promise
    },
    () => {},
  )
  const close = show(() => <Search session={session} />)
  const search = (value: string) =>
    fireEvent.input(screen.getByRole("searchbox"), { target: { value } })
  search("a")
  const cancel = screen.getByRole("button", { name: "Cancel" })
  search("ab")
  expect(answers[0]!.signal.aborted).toBe(true)
  answers[1]!.progress(2)
  expect(screen.getByRole("status").textContent).toBe("Received 2 for ab")
  expect(screen.getByRole("button", { name: "Cancel" })).toBe(cancel)
  fireEvent.click(cancel)
  expect(answers[1]!.signal.aborted).toBe(true)
  search("c")
  answers[2]!.resolve(["city", "coast"])
  expect((await screen.findAllByRole("listitem")).map((item) => item.textContent)).toEqual([
    "city",
    "coast",
  ])
  close()
  expect(session.view.send.search({ query: "d" }).status).toBe("accepted")
  session.stop()
})

it("keeps matching results in one accessible list when earlier blocks disappear", () => {
  const names = Array.from({ length: 600 }, (_, i) => "Town " + i)
  function matches(prefix: string) {
    return blocks(names, (name) => name.startsWith(prefix))
  }
  function Page() {
    const view = machine(
      f.machine(
        { state: "open", data: "" },
        { open: f.on(f.data<string>, { edit: f.stay((_, value: string) => value) }) },
      ),
    )
    return (
      <>
        <input
          type="search"
          aria-label="Find"
          onInput={(event) => view.send.edit(event.currentTarget.value)}
        />
        <Results groups={matches(view.data)} />
      </>
    )
  }
  show(() => <Page />)
  const field = screen.getByRole("searchbox", { name: "Find" })
  const list = screen.getByRole("list")
  const last = screen.getByText("Town 599")
  fireEvent.input(field, { target: { value: "Town 59" } })
  expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual(
    names.filter((name) => name.startsWith("Town 59")),
  )
  expect(screen.getByText("Town 599")).toBe(last)
  fireEvent.input(field, { target: { value: "Town 599" } })
  expect(screen.getByRole("listitem")).toBe(last)
  fireEvent.input(field, { target: { value: "" } })
  expect(screen.getByRole("list")).toBe(list)
  expect(screen.getByText("Town 599")).toBe(last)
})

it("moves keyed elements, renews their data and drops removed listeners", () => {
  type Row = { id: number; name: string }
  const rows = f.machine(
    {
      state: "list",
      data: [
        { id: 1, name: "A" },
        { id: 2, name: "B" },
      ],
    },
    {
      list: f.on(f.data<Row[]>, { replace: f.stay((_, rows: Row[]) => rows) }),
    },
  )
  const app = f.actor(rows)
  const selected: string[] = []
  function Rows() {
    const { data } = actor(app)
    return (
      <div>
        {data.map((row) => (
          <button key={row.id} onClick={() => selected.push(row.name)}>
            {row.name}
          </button>
        ))}
      </div>
    )
  }
  show(() => <Rows />)
  const [a, b] = screen.getAllByRole("button")
  app.view.send.replace([
    { id: 2, name: "New" },
    { id: 1, name: "A" },
  ])
  expect(screen.getAllByRole("button")[0]).toBe(b)
  expect(screen.getByRole("button", { name: "New" })).toBe(b)
  fireEvent.click(b!)
  app.view.send.replace([{ id: 1, name: "A" }])
  fireEvent.click(b!)
  expect(selected).toEqual(["New"])
  expect(screen.getByRole("button")).toBe(a)
  app.stop()
})

it("updates child controls without replacing the video and stops playback on teardown", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const close = show(() => <VideoPlayer src="clip.mp4" title="Field notes" />)
  const video = screen.getByLabelText<HTMLVideoElement>("Field notes", { selector: "video" })
  const controls = screen.getByRole("group")
  const button = screen.getByRole("button", { name: "Play" })
  fireEvent.click(button)
  expect(screen.getByRole("status").textContent).toBe("Playing")
  await vi.advanceTimersByTimeAsync(2500)
  expect(controls.style.opacity).toBe("0")
  fireEvent.pointerMove(video)
  expect(controls.style.opacity).toBe("1")
  button.focus()
  fireEvent.waiting(video)
  expect(screen.getByRole("status").textContent).toBe("Buffering…")
  fireEvent.playing(video)
  await vi.advanceTimersByTimeAsync(2500)
  expect(controls.style.opacity).toBe("1")
  expect(screen.getByRole("button", { name: "Pause" })).toBe(button)
  expect(video.paused).toBe(false)
  close()
  expect(video.paused).toBe(true)
})

it("keeps a root match mounted on re-entry and tears down its query when the state changes", async () => {
  const { Preview, requests } = server()
  const panel = f.machine("open", {
    open: { again: f.to("open"), close: "closed" },
    closed: { show: "open" },
  })
  function Panel() {
    const view = machine(panel)
    return view.match({
      open: ({ send }) => (
        <>
          <Preview id="a/b" />
          <button onClick={send.again}>Again</button>
          <button onClick={send.close}>Close</button>
        </>
      ),
      closed: ({ send }) => <button onClick={send.show}>Show</button>,
    })
  }
  const close = show(() => <Panel />)
  const again = screen.getByRole("button", { name: "Again" })
  fireEvent.click(again)
  expect(screen.getByRole("button", { name: "Again" })).toBe(again)
  expect(requests).toHaveLength(1)
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  expect(requests[0]!.request.signal.aborted).toBe(true)
  expect(screen.queryByRole("status")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Show" }))
  await requests[1]!.reply("Reopened")
  expect(screen.getByRole("status").textContent).toBe("Reopened")
  close()
  expect(screen.queryByRole("status")).toBeNull()
})

it("shows stale data during refresh and keeps an edited draft through background failure", async () => {
  const { editor, preview, requests, draft, saved, edit, click } = server("Old")
  await vi.advanceTimersByTimeAsync(30_001)
  editor()
  preview()
  expect(requests).toHaveLength(1)
  expect(draft().value).toBe("Old")
  expect(saved().getAttribute("aria-busy")).toBe("true")
  edit("Local")
  await requests[0]!.reply("", 500)
  expect(saved().textContent).toBe("Old")
  expect(draft().value).toBe("Local")
  click("Retry load")
  await requests[1]!.reply("Remote")
  expect(saved().textContent).toBe("Remote")
  expect(draft().value).toBe("Local")
})

it("updates the selected text and leaves equal attributes untouched", () => {
  const input = document.createElement("input")
  input.setAttribute("aria-label", "Name")
  function Name() {
    const name = source({
      get: () => input.value,
      subscribe(notify) {
        input.addEventListener("input", notify)
        return () => input.removeEventListener("input", notify)
      },
    })
    return (
      <output aria-label="Greeting" data-empty={name.length === 0}>
        {name || "Anonymous"}
      </output>
    )
  }
  const close = show(() => (
    <>
      {input}
      <Name />
    </>
  ))
  const edit = (value: string) =>
    fireEvent.input(screen.getByRole("textbox", { name: "Name" }), { target: { value } })
  const greeting = screen.getByRole("status", { name: "Greeting" })
  expect(greeting.textContent).toBe("Anonymous")
  edit("A")
  expect(greeting.getAttribute("data-empty")).toBe("false")
  const changes = new MutationObserver(() => {})
  changes.observe(greeting, { attributes: true })
  edit("Ana")
  expect(greeting.textContent).toBe("Ana")
  expect(changes.takeRecords()).toHaveLength(0)
  changes.disconnect()
  close()
  fireEvent.input(input, { target: { value: "After" } })
  expect(greeting.textContent).toBe("Ana")
})

it("replaces a keyed editor and aborts its write without disturbing a shared preview", async () => {
  const { Editor, client, key, preview, draft, requests, edit, click, saved } = server("First")
  const second = ["draft", "work", "second"]
  client.setQueryData(second, "Second")
  const pages = f.machine(
    { state: "open", data: "a/b" },
    {
      open: f.on(f.data<string>, { open: f.to("open", (_, id: string) => id) }),
    },
  )
  function Page() {
    const { data, send } = machine(pages)
    return (
      <>
        <button onClick={() => send.open("a/b")}>First</button>
        <button onClick={() => send.open("second")}>Second</button>
        <Editor id={data} />
      </>
    )
  }
  preview()
  const close = show(() => <Page />)
  const first = draft()
  edit("Unconfirmed")
  click("First")
  expect(draft()).toBe(first)
  expect(first.value).toBe("Unconfirmed")
  await vi.advanceTimersByTimeAsync(1500)
  expect(requests[0]!.request.method).toBe("PUT")
  click("Refresh")
  click("Second")
  expect(requests[0]!.request.signal.aborted).toBe(true)
  expect(requests[1]!.request.signal.aborted).toBe(false)
  expect(draft()).not.toBe(first)
  expect(draft().value).toBe("Second")
  await requests[1]!.reply("Confirmed")
  expect(saved().textContent).toBe("Confirmed")
  expect(draft().value).toBe("Second")
  click("First")
  expect(draft().value).toBe("Confirmed")
  expect(client.getQueryCache().find({ queryKey: second })?.getObserversCount()).toBe(0)
  close()
  expect(client.getQueryCache().find({ queryKey: key })?.getObserversCount()).toBe(1)
})

it("switches the preview in place while the editor finishes the previous shared request", async () => {
  const { Preview, client, editor, draft, requests, saved, click, key } = server()
  editor()
  function Page() {
    const { data, send } = machine(counter)
    return (
      <>
        <button onClick={send.increment}>Switch document</button>
        <Preview id={data % 2 ? "other" : "a/b"} />
      </>
    )
  }
  const close = show(() => <Page />)
  const output = saved()
  const refresh = screen.getByRole("button", { name: "Refresh" })
  expect(requests).toHaveLength(1)
  click("Switch document")
  expect(requests[0]!.request.signal.aborted).toBe(false)
  expect(requests[1]!.request.url).toBe("https://example.test/api/work/documents/other/draft")
  expect(saved()).toBe(output)
  expect(output.getAttribute("aria-busy")).toBe("true")
  await requests[0]!.reply("First")
  expect(draft().value).toBe("First")
  expect(output.textContent).toBe("")
  await requests[1]!.reply("", 503)
  expect(screen.getByText("Preview unavailable")).toBeDefined()
  click("Refresh")
  expect(requests[2]!.request.url).toBe(requests[1]!.request.url)
  await requests[2]!.reply("Second")
  expect(output.textContent).toBe("Second")
  click("Switch document")
  expect(output.textContent).toBe("First")
  expect(screen.getByRole("button", { name: "Refresh" })).toBe(refresh)
  expect(requests).toHaveLength(3)
  click("Switch document")
  click("Refresh")
  click("Switch document")
  expect(requests[3]!.request.signal.aborted).toBe(true)
  expect(client.getQueryCache().find({ queryKey: key })?.getObserversCount()).toBe(2)
  close()
  expect(client.getQueryCache().find({ queryKey: key })?.getObserversCount()).toBe(1)
})

it("updates enabled, selection and placeholder data on the same query observer", async () => {
  const { client, requests, click } = server()
  function Page() {
    const { data, send } = machine(counter)

    const id = data < 3 ? "first" : "second"
    const result = query(client, {
      queryKey: ["text", id],
      enabled: data > 0,
      staleTime: Infinity,
      queryFn: async ({ signal }) => {
        const response = await fetch("/notes/" + id, { signal })
        return response.text()
      },
      placeholderData: (previous) => previous,
      select: (text) => (data < 2 ? text : text.toUpperCase()),
    })
    return (
      <>
        <button onClick={send.increment}>Next</button>
        <output aria-busy={result.isFetching}>
          {result.isPlaceholderData ? "Previous " : ""}
          {result.data ?? "Waiting"}
        </output>
      </>
    )
  }
  const close = show(() => <Page />)
  const output = screen.getByRole("status")
  expect(output.textContent).toBe("Waiting")
  expect(requests).toHaveLength(0)
  click("Next")
  expect(requests[0]!.request.url).toBe("https://example.test/notes/first")
  await requests[0]!.reply("One")
  expect(output.textContent).toBe("One")
  click("Next")
  expect(output.textContent).toBe("ONE")
  expect(requests).toHaveLength(1)
  click("Next")
  expect(output.textContent).toBe("Previous ONE")
  expect(requests[1]!.request.url).toBe("https://example.test/notes/second")
  click("Next")
  expect(requests).toHaveLength(2)
  expect(requests[1]!.request.signal.aborted).toBe(false)
  await requests[1]!.reply("Two")
  expect(output.textContent).toBe("TWO")
  close()
  expect(
    client
      .getQueryCache()
      .find({ queryKey: ["text", "second"] })
      ?.getObserversCount(),
  ).toBe(0)
})

it("moves a preview between clients without mixing their caches", () => {
  const { client, key, saved, click, requests, store } = server("Personal")
  const read = {
    queryKey: key,
    staleTime: 30_000,
    queryFn: ({ signal }: { signal: AbortSignal }) => store.read("a/b", signal),
  }
  const team = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  disposals.push(() => team.clear())
  team.setQueryData(key, "Team")
  function Page() {
    const { data, send } = machine(counter)
    return (
      <>
        <button onClick={send.increment}>Account</button>
        <SavedDocument client={data % 2 ? team : client} read={read} />
      </>
    )
  }
  const close = show(() => <Page />)
  const output = saved()
  expect(output.textContent).toBe("Personal")
  click("Account")
  expect(saved()).toBe(output)
  expect(output.textContent).toBe("Team")
  client.setQueryData(key, "Hidden")
  expect(output.textContent).toBe("Team")
  click("Refresh")
  click("Account")
  expect(requests[0]!.request.signal.aborted).toBe(true)
  expect(output.textContent).toBe("Hidden")
  close()
  for (const app of [client, team])
    expect(app.getQueryCache().find({ queryKey: key })?.getObserversCount()).toBe(0)
})

it("keeps literal text and numbers around a live child without parsing markup", () => {
  const label = "<b>Stock</b> & price"
  function Total() {
    const { data, send } = machine(counter)
    return (
      <button onClick={send.increment}>
        {label} {0} / {data} {["(", -2, ")", false, null]}
      </button>
    )
  }
  show(Total)
  const button = screen.getByRole("button", { name: "<b>Stock</b> & price 0 / 0 (-2)" })
  expect(button.childElementCount).toBe(0)
  fireEvent.click(button)
  expect(screen.getByRole("button", { name: "<b>Stock</b> & price 0 / 1 (-2)" })).toBe(button)
})
