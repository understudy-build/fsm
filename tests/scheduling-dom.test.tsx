// @vitest-environment happy-dom
/** @jsxImportSource @understudy-build/fsm/dom */
import { QueryClient } from "@tanstack/query-core"
import { fireEvent, screen } from "@testing-library/dom"
import * as f from "@understudy-build/fsm"
import { deferred, machine, mount, onDispose } from "@understudy-build/fsm/dom"
import { query } from "@understudy-build/fsm/query"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

let elapsed = 0
let close: () => void
beforeEach(() => {
  elapsed = 0
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  vi.spyOn(performance, "now").mockImplementation(() => elapsed)
})
afterEach(() => {
  close?.()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const search = f.machine(
  { state: "open", data: "" },
  { open: f.on(f.data<string>, { edit: f.stay((_, value: string) => value) }) },
)
function type(value: string) {
  fireEvent.input(screen.getByRole("searchbox"), { target: { value } })
}

it("keeps the input live through a yield and publishes only the newest complete result", () => {
  const started: string[] = []
  function slow(text: string) {
    started.push(text)
    elapsed += 6
    return text.toUpperCase()
  }
  function Search() {
    const view = machine(search)
    const result = deferred(view.data)
    return (
      <>
        <input
          type="search"
          aria-label="Find"
          value={view.data}
          onInput={(e) => view.send.edit(e.currentTarget.value)}
        />
        <output>
          {view.data} / {slow(result)} / {result.length}
        </output>
      </>
    )
  }
  close = mount(document.body, () => <Search />)
  const field = screen.getByRole<HTMLInputElement>("searchbox")
  field.focus()
  const output = screen.getByRole("status")
  type("l")
  type("lo")
  expect(output.textContent).toBe("lo /  / 0")
  expect(started).toEqual([""])
  vi.advanceTimersToNextTimer()
  expect(started).toEqual(["", "lo"])
  expect(output.textContent).toBe("lo /  / 0")
  type("london")
  field.setSelectionRange(1, 4)
  expect(output.textContent).toBe("london /  / 0")
  vi.runAllTimers()
  expect(output.textContent).toBe("london / LONDON / 6")
  expect(document.activeElement).toBe(field)
  expect([field.selectionStart, field.selectionEnd]).toEqual([1, 4])
})

it("resumes a yielded calculation without repeating completed bindings", () => {
  const reads: string[] = []
  function slow(value: string) {
    elapsed += 6
    reads.push(value)
    return value
  }
  function Page() {
    const { data, send } = machine(search)
    const result = deferred(data)
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <output>
          {slow(result)} {slow(result + "!")}
        </output>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("ok")
  vi.advanceTimersToNextTimer()
  expect(screen.getByRole("status").textContent).toBe(" !")
  vi.runAllTimers()
  expect(screen.getByRole("status").textContent).toBe("ok ok!")
  expect(reads).toEqual(["", "!", "ok", "ok!"])
})

it("interrupts a keyed list between rows, disposes abandoned work and cancels on close", () => {
  const starts: string[] = []
  const cleanups: string[] = []
  const refs: string[] = []
  function Row({ id }: { id: string }) {
    function begin(key: string) {
      starts.push(key)
      elapsed += 6
      return key
    }
    onDispose(() => cleanups.push(id))
    return <li ref={() => refs.push(id)}>{begin(id)}</li>
  }
  function Page() {
    const { data, send } = machine(search)
    const result = deferred(data)
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <ul>
          {Array.from(result).map((id) => (
            <Row key={id} id={id} />
          ))}
        </ul>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("abc")
  vi.advanceTimersToNextTimer()
  expect(starts).toEqual(["a"])
  expect(screen.queryAllByRole("listitem")).toHaveLength(0)
  type("xyz")
  expect(cleanups).toEqual(["a"])
  vi.runAllTimers()
  expect(refs).toEqual(["x", "y", "z"])
  expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual(refs)
  type("123")
  vi.advanceTimersToNextTimer()
  expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual(refs)
  close()
  expect(cleanups).toEqual(["a", "1", "z", "y", "x"])
  vi.runAllTimers()
  expect(screen.queryByRole("list")).toBeNull()
  expect(refs).toEqual(["x", "y", "z"])
  expect(starts).toEqual(["a", "x", "y", "z", "1"])
})

it("keeps the active observer current while another key is paused, then rechecks the candidate cache", () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  client.setQueryData([""], "Original")
  client.setQueryData(["next"], "Shared")
  function slow(value: string) {
    elapsed += 6
    return value
  }
  function Page() {
    const { data, send } = machine(search)
    const key = deferred(data)
    const result = query(client, {
      queryKey: [key],
      queryFn: async () => "Fetched",
      staleTime: Infinity,
      notifyOnChangeProps: ["data"],
    })
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <output>
          {slow(key)} = {result.data}
        </output>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("next")
  vi.advanceTimersToNextTimer()
  const output = screen.getByRole("status")
  expect(output.textContent).toBe(" = Original")
  client.setQueryData([""], "Shared")
  expect(output.textContent).toBe(" = Shared")
  vi.advanceTimersToNextTimer()
  client.setQueryData(["next"], "Revised")
  expect(output.textContent).toBe(" = Shared")
  vi.runAllTimers()
  expect(output.textContent).toBe("next = Revised")
  client.setQueryData([""], "Old")
  expect(output.textContent).toBe("next = Revised")
  close()
  client.clear()
})

it("reports a failed background render and retries its other deferred inputs on recovery", () => {
  function check(text: string) {
    if (text === "bad") throw new Error("Cannot display")
    return text
  }
  function Page() {
    const { data, send } = machine(search)
    const length = deferred(data.length)
    const text = deferred(data)
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <output>
          {length} / {check(text)}
        </output>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("bad")
  expect(() => vi.runAllTimers()).toThrow("Cannot display")
  expect(screen.getByRole("status").textContent).toBe("0 / ")
  type("new")
  vi.runAllTimers()
  expect(screen.getByRole("status").textContent).toBe("3 / new")
})

it("keeps live actions urgent and starts owned work only for a committed replacement", () => {
  const starts: string[] = []
  const loading = f.machine("loading", {
    loading: { load: f.task({ done: "done", fail: "done" }) },
    done: {},
  })
  function slow(name: string) {
    elapsed += 6
    return name
  }
  function Detail({ name }: { name: string }) {
    const view = machine(loading, {
      tasks: {
        load: async () => {
          starts.push(name)
          await new Promise(() => {})
        },
      },
    })
    return (
      <p>
        {view.state} {slow(name)}
      </p>
    )
  }
  function Page() {
    const { data, send } = machine(search)
    const result = deferred(data)
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        {result ? (
          <Detail key={result} name={result} />
        ) : (
          <button onClick={() => send.edit("latest")}>Open latest</button>
        )}
        <output>{result}</output>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("abandoned")
  vi.advanceTimersToNextTimer()
  expect(starts).toEqual([])
  fireEvent.click(screen.getByRole("button", { name: "Open latest" }))
  vi.runAllTimers()
  expect(screen.getByText("loading latest")).toBeTruthy()
  expect(starts).toEqual(["latest"])
})

it("starts a deferred fetch once when the unused query expires between slices", () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } })
  const requests: string[] = []
  function slow(value: string) {
    elapsed += 6
    return value
  }
  function Page() {
    const { data, send } = machine(search)
    const key = deferred(data)
    const result = query(client, {
      queryKey: [key],
      enabled: !!key,
      queryFn: async () => {
        requests.push(key)
        return new Promise<string>(() => {})
      },
    })
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <output>
          {slow(key)} {result.isFetching ? "loading" : "idle"}
        </output>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("latest")
  vi.advanceTimersToNextTimer()
  expect(requests).toEqual([])
  vi.runAllTimers()
  expect(requests).toEqual(["latest"])
  expect(screen.getByRole("status").textContent).toBe("latest loading")
  close()
  client.clear()
})

const clock = f.machine(
  { state: "playing", data: 0 },
  { playing: f.on(f.data<number>, { tick: f.stay((n) => n + 1) }) },
)

it("finishes a list under continuous playback without repeating a row", () => {
  const started: string[] = []
  function render(id: string) {
    started.push(id)
    elapsed += 6
    return id
  }
  function Page() {
    const { data, send } = machine(search)
    const player = machine(clock)
    const result = deferred(data)
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <button onClick={player.send.tick}>Advance</button>
        <output>{player.data}</output>
        <ul>
          {Array.from(result).map((id) => (
            <li key={id}>{render(id)}</li>
          ))}
        </ul>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("abc")
  for (let tick = 1; tick <= 3; tick++) {
    vi.advanceTimersToNextTimer()
    fireEvent.click(screen.getByRole("button", { name: "Advance" }))
    expect(screen.getByRole("status").textContent).toBe(String(tick))
    expect(screen.queryByRole("listitem")).toBeNull()
  }
  vi.advanceTimersToNextTimer()
  expect(started).toEqual(["a", "b", "c"])
  expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual(started)
})

it("queues an independent deferred update behind the paused one", () => {
  const started: string[] = []
  function slow(value: string) {
    started.push(value)
    elapsed += 6
    return value
  }
  function Page() {
    const { data, send } = machine(search)
    const player = machine(clock)
    const result = deferred(data)
    const position = deferred(player.data)
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <button onClick={player.send.tick}>Advance</button>
        <output>
          {slow(result)} {result.length} / {position}
        </output>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("ok")
  vi.advanceTimersToNextTimer()
  fireEvent.click(screen.getByRole("button"))
  vi.runAllTimers()
  expect(started).toEqual(["", "ok"])
  expect(screen.getByRole("status").textContent).toBe("ok 2 / 1")
})

it("shows only committed derived values to a new urgent reader and updates it on resume", () => {
  function slow(value: string) {
    elapsed += 6
    return value
  }
  function Page() {
    const { data, send } = machine(search)
    const player = machine(clock)
    const result = deferred(data)
    const label = result.toUpperCase() || "Empty"
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <button onClick={player.send.tick}>Show</button>
        <p>
          {slow(label)} {result.length}
        </p>
        <output>{player.data ? label : "Hidden"}</output>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("abc")
  vi.advanceTimersToNextTimer()
  fireEvent.click(screen.getByRole("button"))
  expect(screen.getByRole("status").textContent).toBe("Empty")
  vi.runAllTimers()
  expect(screen.getByRole("status").textContent).toBe("ABC")
})

it("discards paused descendants before their owner leaves while keeping the mount alive", () => {
  const refs: string[] = []
  const removed: string[] = []
  function Row({ id }: { id: string }) {
    elapsed += 6
    onDispose(() => removed.push(id))
    return <li ref={() => refs.push(id)}>{id}</li>
  }
  function List({ text }: { text: string }) {
    return (
      <ul>
        {Array.from(text).map((id) => (
          <Row key={id} id={id} />
        ))}
      </ul>
    )
  }
  function Page() {
    const { data, send } = machine(search)
    const player = machine(clock)
    const result = deferred(data)
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <button onClick={player.send.tick}>Hide</button>
        {player.data === 0 && <List text={result} />}
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("abc")
  vi.advanceTimersToNextTimer()
  fireEvent.click(screen.getByRole("button"))
  expect(removed).toEqual(["a"])
  vi.runAllTimers()
  expect(refs).toEqual([])
  expect(screen.queryByRole("list")).toBeNull()
})

it("restarts on a changed input read only by a tentative child", () => {
  const starts: number[] = []
  const shown: number[] = []
  function slow(position: number) {
    starts.push(position)
    elapsed += 6
    return position
  }
  function Page() {
    const { data, send } = machine(search)
    const result = deferred(data)
    const player = machine(clock)
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <button onClick={player.send.tick}>Advance</button>
        {result && <p ref={(node) => shown.push(Number(node.textContent))}>{slow(player.data)}</p>}
        <output>{result}</output>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("show")
  vi.advanceTimersToNextTimer()
  expect(starts).toEqual([0])
  fireEvent.click(screen.getByRole("button"))
  expect(screen.queryByRole("paragraph")).toBeNull()
  vi.runAllTimers()
  expect(shown).toEqual([1])
  expect(screen.getByRole("paragraph").textContent).toBe("1")
})

it("abandons a partial key index before reading the rest of an obsolete list", () => {
  const reads: string[] = []
  function choices(text: string) {
    return Array.from(text, (name) => ({
      get id() {
        reads.push(name)
        elapsed += 6
        return name
      },
    }))
  }
  function Page() {
    const { data, send } = machine(search)
    const result = deferred(data)
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <ul>
          {choices(result).map((row) => (
            <li key={row.id}>{row.id}</li>
          ))}
        </ul>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("abc")
  vi.advanceTimersToNextTimer()
  expect(reads).toEqual(["a"])
  expect(screen.queryByRole("listitem")).toBeNull()
  type("da")
  vi.runAllTimers()
  expect(reads).toEqual(["a", "d", "a"])
  expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual(["d", "a"])
})

it("keeps live rows through an interrupted replacement and a foreign insertion during a yield", () => {
  function slow(id: string) {
    elapsed += 6
    return id
  }
  function Page() {
    const { data, send } = machine(search)
    const result = deferred(data)
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <ul>
          {Array.from(result).map((id) => (
            <li key={id}>{slow(id)}</li>
          ))}
        </ul>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("abc")
  vi.runAllTimers()
  const b = screen.getByText("b")
  type("de")
  vi.advanceTimersToNextTimer()
  expect(screen.getByText("b")).toBe(b)
  type("bc")
  vi.runAllTimers()
  expect(screen.getByText("b")).toBe(b)
  type("xy")
  vi.advanceTimersToNextTimer()
  const extra = document.createElement("li")
  extra.textContent = "Pinned"
  b.after(extra)
  vi.runAllTimers()
  expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
    "Pinned",
    "x",
    "y",
  ])
  expect(screen.getByText("Pinned")).toBe(extra)
})

function choices(value: string) {
  return Array.from(value, (id) => ({
    id,
    get label() {
      elapsed += 6
      return id.toUpperCase()
    },
  }))
}

it("publishes only complete nested lists when a replacement interrupts row creation", () => {
  const attached: string[] = []
  function Page() {
    const { data, send } = machine(search)
    const result = deferred(data)
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <ul key={result} ref={(node) => attached.push(node.textContent!)}>
          {choices(result).map((item) => (
            <li key={item.id} class="choice">
              {item.label}
            </li>
          ))}
        </ul>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("ab")
  vi.runAllTimers()
  const previous = screen.getByRole("list")
  const start = elapsed
  type("xyz")
  vi.advanceTimersToNextTimer()
  expect(elapsed).toBeGreaterThan(start)
  expect(screen.getByRole("list")).toBe(previous)
  expect(previous.textContent).toBe("AB")
  type("cd")
  vi.runAllTimers()
  expect(attached).toEqual(["", "AB", "CD"])
  expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual(["C", "D"])
  expect(previous.isConnected).toBe(false)
})

it("checks a departing group at commit when an item moves during a yield", () => {
  function groups(text: string) {
    return [{ name: text || "Old", items: choices(text || "ab") }]
  }
  function Page() {
    const { data, send } = machine(search)
    const result = deferred(data)
    return (
      <main>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        {groups(result).map((group) => (
          <section key={group.name} aria-label={group.name}>
            {group.items.map((item) => (
              <button key={item.id}>{item.label}</button>
            ))}
          </section>
        ))}
      </main>
    )
  }
  close = mount(document.body, () => <Page />)
  const old = screen.getByRole("region", { name: "Old" })
  const a = screen.getByRole("button", { name: "A" })
  type("cd")
  vi.advanceTimersToNextTimer()
  expect(old.isConnected).toBe(true)
  screen.getByRole("main").append(a)
  const note = document.createElement("span")
  note.textContent = "Pinned"
  old.prepend(note)
  vi.runAllTimers()
  expect(screen.getAllByRole("button").map((row) => row.textContent)).toEqual(["C", "D"])
  expect(old.isConnected).toBe(false)
  expect(old.textContent).toBe("Pinned")
})

it("keeps a focused foreign sibling when a plain list replacement resumes", () => {
  function Page() {
    const { data, send } = machine(search)
    const result = deferred(data)
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <section aria-label="Choices">
          {choices(result).map((item) => (
            <button key={item.id}>{item.label}</button>
          ))}
        </section>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("ab")
  vi.runAllTimers()
  const a = screen.getByRole("button", { name: "A" })
  type("cd")
  vi.advanceTimersToNextTimer()
  const field = document.createElement("input")
  field.setAttribute("aria-label", "Note")
  field.value = "Draft"
  a.after(field)
  field.focus()
  field.setSelectionRange(1, 3)
  expect(screen.getByRole("button", { name: "A" })).toBe(a)
  vi.runAllTimers()
  expect(a.isConnected).toBe(false)
  expect(screen.getAllByRole("button").map((row) => row.textContent)).toEqual(["C", "D"])
  expect(screen.getByRole("textbox", { name: "Note" })).toBe(field)
  expect(document.activeElement).toBe(field)
  expect([field.selectionStart, field.selectionEnd]).toEqual([1, 3])
})

it("reconciles an urgent first read of a row while its replacement is paused", () => {
  function slow(value: string) {
    elapsed += 6
    return value
  }
  function Page() {
    const { data, send } = machine(search)
    const details = machine(search)
    const result = deferred(data)
    const rows = [{ id: "A", label: result || "Initial" }]
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <button onClick={() => details.send.edit("show")}>Show</button>
        <ul>
          {rows.map((row) => (
            <li key={row.id}>
              {row.id}
              {details.data && <span>{row.label}</span>}
            </li>
          ))}
        </ul>
        <output>{slow(result)}</output>
        <output>{result}</output>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  const row = screen.getByRole("listitem")
  type("Updated")
  vi.advanceTimersToNextTimer()
  fireEvent.click(screen.getByRole("button", { name: "Show" }))
  expect(row.textContent).toBe("AInitial")
  vi.runAllTimers()
  expect(screen.getByRole("listitem")).toBe(row)
  expect(row.textContent).toBe("AUpdated")
})

it("discards paused label edits and updates the same text nodes with the newest result", () => {
  function choices(filter: string) {
    return ["A", "B"].map((id) => ({
      id,
      get label() {
        elapsed += 6
        return id + filter
      },
    }))
  }
  function Page() {
    const { data, send } = machine(search)
    const result = deferred(data)
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <ul>
          {choices(result).map((row) => (
            <li key={row.id}>{row.label}</li>
          ))}
        </ul>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  const rows = () => screen.getAllByRole("listitem")
  const original = rows().map((row) => row.firstChild)
  type("1")
  vi.advanceTimersToNextTimer()
  expect(rows().map((row) => row.textContent)).toEqual(["A", "B"])
  type("2")
  vi.runAllTimers()
  expect(rows().map((row) => row.textContent)).toEqual(["A2", "B2"])
  rows().forEach((row, i) => expect(row.firstChild).toBe(original[i]))
})

it("rechecks a row first read by an urgent shared input during a paused edit", () => {
  function slow(value: string) {
    elapsed += 6
    return value
  }
  function Page() {
    const { data, send } = machine(search)
    const details = machine(search)
    const result = deferred(data)
    const rows = [{ id: 1, title: result || "Original" }]
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <button onClick={() => details.send.edit("show")}>Reveal</button>
        <ul>
          {rows.map((row) => (
            <li key={row.id}>{details.data ? row.title : "Hidden"}</li>
          ))}
        </ul>
        <output>{slow(result)}</output>
        <output>{result}</output>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  const item = screen.getByText("Hidden")
  type("Updated")
  vi.advanceTimersToNextTimer()
  fireEvent.click(screen.getByRole("button", { name: "Reveal" }))
  expect(item.textContent).toBe("Original")
  vi.runAllTimers()
  expect(screen.getByRole("listitem")).toBe(item)
  expect(item.textContent).toBe("Updated")
})

it("continues paused work on an equal selection and restarts on a changed one", () => {
  const reads: string[] = []
  function slow(value: string) {
    reads.push(value)
    elapsed += 6
    return value
  }
  function Page() {
    const { data, send } = machine(search)
    const player = machine(clock)
    const minute = Math.floor(player.data / 2)
    const result = deferred(data)
    return (
      <>
        <input type="search" aria-label="Find" onInput={(e) => send.edit(e.currentTarget.value)} />
        <button onClick={player.send.tick}>Advance</button>
        <output>
          {slow(result + minute)} / {result}
        </output>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  const output = screen.getByRole("status")
  const advance = screen.getByRole("button")
  type("A")
  vi.advanceTimersToNextTimer()
  fireEvent.click(advance)
  vi.runAllTimers()
  expect(output.textContent).toBe("A0 / A")
  expect(reads).toEqual(["0", "A0"])
  type("B")
  vi.advanceTimersToNextTimer()
  fireEvent.click(advance)
  expect(output.textContent).toBe("A1 / A")
  vi.runAllTimers()
  expect(output.textContent).toBe("B1 / B")
})

it("checks a newly revealed price when a deferred table update is paused", () => {
  const items = [0, 1] as const
  function table(text: string) {
    return {
      get 0() {
        elapsed += 6
        return text + " Tea"
      },
      1: text + " Milk",
    }
  }
  function Page() {
    const view = machine(search)
    const visible = machine(clock)
    const prices = deferred(table(view.data))
    return (
      <>
        <input
          type="search"
          aria-label="Find"
          onInput={(e) => view.send.edit(e.currentTarget.value)}
        />
        <button onClick={visible.send.tick}>Reveal</button>
        <ul>
          {items.map((id) => (
            <li key={id}>{id === 0 || visible.data ? prices[id] : "Hidden"}</li>
          ))}
        </ul>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  const milk = screen.getByText("Hidden")
  type("Updated")
  vi.advanceTimersToNextTimer()
  fireEvent.click(screen.getByRole("button", { name: "Reveal" }))
  expect(screen.getByText("Milk")).toBe(milk)
  vi.runAllTimers()
  expect(screen.getByText("Updated Milk")).toBe(milk)
  expect(screen.getByText("Updated Tea")).toBeDefined()
})

it("keeps a newly visible price subscribed when a pending row with the same key is discarded", () => {
  const tea = { id: "Tea", price: 0 }
  const milk = { id: "Milk", price: 0 }
  function label(item: typeof tea, price: number) {
    if (item === milk) elapsed += 6
    return item.id + " " + price
  }
  const catalog = f.machine(
    { state: "open", data: [0] },
    { open: f.on(f.data<readonly number[]>, { raise: f.stay(() => [1]) }) },
  )
  function Page() {
    const filter = machine(search)
    const reveal = machine(clock)
    const cost = machine(catalog)
    const result = deferred(filter.data)
    const rows = result ? [tea, milk] : [tea]
    return (
      <>
        <input
          type="search"
          aria-label="Find"
          onInput={(e) => filter.send.edit(e.currentTarget.value)}
        />
        <button onClick={reveal.send.tick}>Reveal</button>
        <button onClick={cost.send.raise}>Raise price</button>
        <ul>
          {rows.map((row) => (
            <li key={row.id}>
              {row.id === "Milk" || reveal.data ? label(row, cost.data[row.price]!) : "Hidden"}
            </li>
          ))}
        </ul>
      </>
    )
  }
  close = mount(document.body, () => <Page />)
  type("Milk")
  vi.advanceTimersToNextTimer()
  expect(screen.getByRole("listitem").textContent).toBe("Hidden")
  fireEvent.click(screen.getByRole("button", { name: "Reveal" }))
  const row = screen.getByText("Tea 0")
  type("")
  vi.runAllTimers()
  fireEvent.click(screen.getByRole("button", { name: "Raise price" }))
  expect(screen.getByRole("listitem")).toBe(row)
  expect(row.textContent).toBe("Tea 1")
})
