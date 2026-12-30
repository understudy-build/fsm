// @vitest-environment happy-dom
/** @jsxImportSource @understudy-build/fsm/dom */
import { QueryClient } from "@tanstack/query-core"
import { fireEvent, screen } from "@testing-library/dom"
import * as f from "@understudy-build/fsm"
import {
  actor,
  batch,
  machine,
  mount,
  onDispose,
  source,
  type Source,
} from "@understudy-build/fsm/dom"
import { query } from "@understudy-build/fsm/query"
import { afterEach, expect, it } from "vitest"

const stops: (() => void)[] = []
function show(render: () => Node) {
  const close = mount(document.body, render)
  stops.push(close)
  return close
}
afterEach(() => {
  for (const stop of stops.splice(0).reverse()) stop()
})

const counter = f.machine(
  { state: "active", data: 0 },
  { active: f.on(f.data<number>, { add: f.to("active", (n) => n + 1) }) },
)
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }))

it("restores a refused edit without losing the visit, caret or borrowed session", () => {
  const title = f.machine(
    { state: "editing", data: "Notes" },
    {
      editing: f.on(f.data<string>, {
        edit: f.to("editing", (_, title: string) => (title.trim() ? title : f.refuse("required"))),
      }),
    },
  )
  const session = f.actor(title)
  stops.push(session.stop)
  const refusals: "required"[] = []
  function Form() {
    const { data, send } = actor(session)
    return (
      <input
        aria-label="Title"
        value={data}
        onInput={(event) => {
          const result = send.edit(event.currentTarget.value)
          if (result.status === "refused") refusals.push(result.reason)
        }}
      />
    )
  }
  const close = show(() => <Form />)
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Title" })
  input.focus()
  const first = session.view.send.edit
  fireEvent.input(input, { target: { value: "" } })
  expect(refusals).toEqual(["required"])
  expect(session.view.send.edit).toBe(first)
  expect(input.value).toBe("Notes")
  batch(() => {
    input.value = "My notes"
    input.setSelectionRange(2, 4, "backward")
    fireEvent.input(input)
    expect(session.view.data).toBe("My notes")
    expect(input.value).toBe("My notes")
  })
  expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([
    2,
    4,
    "backward",
  ])
  expect(first("late").status).toBe("stale")
  fireEvent.input(input, { target: { value: "" } })
  expect(input.value).toBe("My notes")
  close()
  expect(session.view.send.edit("Next").status).toBe("accepted")
})

it("restores checked when the handler leaves the model unchanged", () => {
  function Consent() {
    const { data } = machine(counter)
    return <input type="checkbox" aria-label="Accept" checked={data > 0} onChange={() => {}} />
  }
  show(() => <Consent />)
  const box = screen.getByRole<HTMLInputElement>("checkbox", { name: "Accept" })
  fireEvent.click(box)
  expect(box.checked).toBe(false)
})

it("commits one consistent total per event or nested batch while actors advance immediately", () => {
  const a = f.actor(counter)
  const b = f.actor(counter)
  stops.push(a.stop, b.stop)
  function App() {
    const left = actor(a)
    const right = actor(b)
    return (
      <>
        <button
          onClick={() => {
            left.send.add()
            right.send.add()
          }}
        >
          Add both
        </button>
        <output>
          {left.data} + {right.data} = {left.data + right.data}
        </output>
      </>
    )
  }
  show(() => <App />)
  const total = screen.getByRole("status")
  const changes = new MutationObserver(() => {})
  changes.observe(total, { characterData: true, subtree: true })
  click("Add both")
  expect(total.textContent).toBe("1 + 1 = 2")
  expect(changes.takeRecords()).toHaveLength(3)
  batch(() => {
    a.view.send.add()
    batch(() => b.view.send.add())
    expect(a.view.data).toBe(2)
    expect(total.textContent).toBe("1 + 1 = 2")
  })
  expect(total.textContent).toBe("2 + 2 = 4")
  expect(changes.takeRecords()).toHaveLength(3)
  changes.disconnect()
})

function store<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
    set(next: T) {
      value = next
      for (const notify of listeners) notify()
    },
  }
}

it("keeps the replacement live and releases the previous reader once when cleanup throws", () => {
  const selected = store<Source<string>>({
    get: () => "First",
    subscribe() {
      return () => {
        throw new Error("Cannot disconnect")
      }
    },
  })
  const other = store("Second")
  function Page() {
    const channel = source(selected)
    const message = source(channel)
    return <output>{message}</output>
  }
  const close = show(() => <Page />)
  const output = screen.getByRole("status")
  expect(output.textContent).toBe("First")
  expect(() => selected.set(other)).toThrow("Cannot disconnect")
  other.set("Updated")
  expect(output.textContent).toBe("Updated")
  close()
  expect(screen.queryByRole("status")).toBeNull()
})

it("keeps all text, properties and handlers at the last successful commit and retries dirty bindings", () => {
  const name = store("A")
  const valid = store(true)
  const picks: string[] = []
  function label(ok: boolean) {
    if (!ok) throw new Error("Cannot format")
    return "OK"
  }
  function Page() {
    const text = source(name)
    const ok = source(valid)
    return (
      <>
        <input aria-label="Name" value={text} />
        <button title={text} onClick={() => picks.push(text)}>
          Pick {text}
        </button>
        <output>{label(ok)}</output>
      </>
    )
  }
  show(() => <Page />)
  const input = screen.getByRole<HTMLInputElement>("textbox")
  const button = screen.getByRole("button")
  input.focus()
  input.select()
  expect(() =>
    batch(() => {
      name.set("B")
      valid.set(false)
    }),
  ).toThrow("Cannot format")
  expect(input.value).toBe("A")
  expect(document.activeElement).toBe(input)
  expect(input.selectionEnd).toBe(1)
  expect(button.title).toBe("A")
  click("Pick A")
  valid.set(true)
  expect(input.value).toBe("B")
  expect(button.title).toBe("B")
  click("Pick B")
  expect(picks).toEqual(["A", "B"])
})

it("keeps the active branch and row order when later work fails, then recovers", () => {
  const page = store(0)
  const removed: string[] = []
  function Card({ id }: { id: string }) {
    const local = machine(counter)
    onDispose(() => removed.push(id))
    return (
      <button onClick={local.send.add}>
        {id} {local.data}
      </button>
    )
  }
  function check(n: number) {
    if (n === 1) throw new Error("Cannot finish page")
    return n
  }
  function App() {
    const n = source(page)
    const id = n ? "New" : "Old"
    const rows = n
      ? [
          { id: 2, name: "Revised" },
          { id: 3, name: "C" },
        ]
      : [
          { id: 1, name: "A" },
          { id: 2, name: "B" },
        ]
    return (
      <>
        <Card key={id} id={id} />
        <ul>
          {rows.map((row) => (
            <li key={row.id}>{row.name}</li>
          ))}
        </ul>
        <output>{check(n)}</output>
      </>
    )
  }
  show(() => <App />)
  click("Old 0")
  const old = screen.getByRole("button")
  old.focus()
  const b = screen.getByText("B")
  expect(() => page.set(1)).toThrow("Cannot finish page")
  expect(document.activeElement).toBe(old)
  expect(removed).toEqual(["New"])
  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["A", "B"])
  click("Old 1")
  expect(screen.getByRole("button", { name: "Old 2" })).toBe(old)
  page.set(2)
  expect(screen.getByRole("button", { name: "New 0" })).toBeDefined()
  expect(screen.getByText("Revised")).toBe(b)
  expect(removed).toEqual(["New", "Old"])
})

it("starts tasks, query fetches, refs and store subscriptions only for a committed branch", () => {
  const page = store(0)
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  stops.push(() => client.clear())
  const starts: string[] = []
  const loading = f.machine("loading", {
    loading: { load: f.task({ done: "done", fail: "done" }) },
    done: {},
  })
  const shared = {
    get: () => "ready",
    subscribe() {
      starts.push("subscribe")
      return () => starts.push("unsubscribe")
    },
  }
  function Child() {
    const view = machine(loading, {
      tasks: {
        load: async () => {
          starts.push(document.querySelector("input") ? "task" : "too early")
          await new Promise(() => {})
        },
      },
    })
    const saved = query(client, {
      queryKey: ["test"],
      queryFn: async () => {
        starts.push("fetch")
        return new Promise<string>(() => {})
      },
    })
    const status = source(shared)
    return (
      <input
        aria-label="Work"
        ref={() => starts.push("ref")}
        value={saved.data ?? view.state + " " + status}
      />
    )
  }
  function check(n: number) {
    if (n === 1) throw new Error("Cannot finish page")
    return n
  }
  function App() {
    const n = source(page)
    return (
      <>
        {n > 0 && <Child />}
        <output>{check(n)}</output>
      </>
    )
  }
  const close = show(() => <App />)
  expect(() => page.set(1)).toThrow("Cannot finish page")
  expect(starts).toEqual([])
  expect(screen.queryByRole("textbox")).toBeNull()
  page.set(2)
  expect(screen.getByRole("textbox")).toHaveProperty("value", "loading ready")
  expect(starts).toEqual(["ref", "task", "fetch", "subscribe"])
  close()
  expect(starts.at(-1)).toBe("unsubscribe")
})

it("runs refs in registration order and reports failures after the remaining refs run", () => {
  const visible = store(false)
  const calls: string[] = []
  const failure = new Error("Cannot initialize")
  function record(this: void, node: HTMLElement) {
    expect(this).toBeUndefined()
    expect(node.isConnected).toBe(true)
    calls.push(node.title)
  }
  function Page() {
    const open = source(visible)
    return (
      <main>
        {open && (
          <section title="Form" ref={record}>
            <input title="Name" ref={record} />
            <button
              ref={() => {
                throw failure
              }}
            >
              Clear
            </button>
            <button title="Save" ref={record}>
              Save
            </button>
          </section>
        )}
      </main>
    )
  }
  show(() => <Page />)
  expect(() => visible.set(true)).toThrow(failure)
  expect(screen.getByRole("button", { name: "Save" }).isConnected).toBe(true)
  expect(calls).toEqual(["Name", "Save", "Form"])
})

it("stops delivering refs when a callback closes its mount", () => {
  const visible = store(false)
  const calls: string[] = []
  function Page() {
    const open = source(visible)
    return (
      <main>
        <button onClick={() => visible.set(true)}>Open</button>
        {open && (
          <section ref={() => calls.push("Form")}>
            <input
              aria-label="Name"
              ref={() => {
                calls.push("Name")
                close()
              }}
            />
          </section>
        )}
      </main>
    )
  }
  const close = show(() => <Page />)
  click("Open")
  expect(screen.queryByRole("main")).toBeNull()
  expect(calls).toEqual(["Name"])
})

it("discards a stale preparation when a source changes before commit", () => {
  const input = store("first")
  const refs: string[] = []
  function Interruption() {
    if (input.get() === "first") input.set("newest")
    return <span>Ready</span>
  }
  function App() {
    const name = source(input)
    return (
      <>
        <input aria-label="Name" value={name} ref={(node) => refs.push(node.value)} />
        <Interruption />
      </>
    )
  }
  show(() => <App />)
  expect(refs).toEqual(["newest"])
  expect(screen.getByRole("textbox")).toHaveProperty("value", "newest")
})

it("retains the live observer and avoids speculative fetches when a new key fails to render", () => {
  const page = store("one")
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  stops.push(() => client.clear())
  const requests: string[] = []
  client.setQueryData(["one"], "First")
  client.setQueryData(["three"], "Third")
  function label(name: string) {
    if (name === "two") throw new Error("Missing page")
    return name
  }
  function Page() {
    const id = source(page)
    const result = query(client, {
      queryKey: [id],
      staleTime: Infinity,
      queryFn: async () => {
        requests.push(id)
        return new Promise<string>(() => {})
      },
    })
    return (
      <>
        <output>{result.data ?? "Waiting"}</output>
        <button
          onClick={() => {
            void result.refetch()
          }}
        >
          Refresh {label(id)}
        </button>
      </>
    )
  }
  show(() => <Page />)
  const output = screen.getByRole("status")
  expect(() => page.set("two")).toThrow("Missing page")
  expect(requests).toEqual([])
  expect(output.textContent).toBe("First")
  client.setQueryData(["one"], "Revised")
  expect(output.textContent).toBe("Revised")
  click("Refresh one")
  expect(requests).toEqual(["one"])
  page.set("three")
  expect(output.textContent).toBe("Third")
})

it("revalidates already subscribed inputs and publishes only the latest preparation", () => {
  const count = store(0)
  function label(n: number) {
    if (n === 1) count.set(2)
    return String(n)
  }
  function Page() {
    const value = source(count)
    return <output>{label(value)}</output>
  }
  show(() => <Page />)
  const output = screen.getByRole("status")
  const changes = new MutationObserver(() => {})
  changes.observe(output, { characterData: true, subtree: true })
  count.set(1)
  expect(output.textContent).toBe("2")
  expect(changes.takeRecords()).toHaveLength(1)
  changes.disconnect()
})

it("does not replace another viewer's query function during discarded setup", async () => {
  const page = store(false)
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  stops.push(() => client.clear())
  const key = ["shared"]
  client.setQueryData(key, "Initial")
  function Viewer({ name }: { name: string }) {
    const saved = query(client, { queryKey: key, staleTime: Infinity, queryFn: async () => name })
    return <output>{saved.data}</output>
  }
  function Broken(): never {
    throw new Error("Cannot display")
  }
  function App() {
    const open = source(page)
    return (
      <>
        <Viewer name="Live" />
        {open && (
          <>
            <Viewer name="Abandoned" />
            <Broken />
          </>
        )}
      </>
    )
  }
  show(() => <App />)
  expect(() => page.set(true)).toThrow("Cannot display")
  await client.refetchQueries({ queryKey: key })
  expect(screen.getByRole("status").textContent).toBe("Live")
})

it("commits independent mounts and skips a mount closed inside a batch", () => {
  const change = store("before")
  function reject(value: string) {
    if (value === "after") throw new Error("Cannot display")
    return value
  }
  function Page() {
    const value = source(change)
    return <output aria-label="Valid">{value}</output>
  }
  function Broken() {
    const value = source(change)
    return <output aria-label="Broken">{reject(value)}</output>
  }
  show(() => <Broken />)
  show(() => <Page />)
  const refs: Node[] = []
  expect(() =>
    batch(() => {
      change.set("after")
      const close = show(() => <input aria-label="Cancelled" ref={(node) => refs.push(node)} />)
      close()
    }),
  ).toThrow("Cannot display")
  expect(screen.getByRole("status", { name: "Broken" }).textContent).toBe("before")
  expect(screen.getByRole("status", { name: "Valid" }).textContent).toBe("after")
  expect(refs).toEqual([])
})

it("keeps a borrowed node in its original parent if a candidate fails", () => {
  const page = store(false)
  const field = document.createElement("input")
  field.setAttribute("aria-label", "Original")
  function Broken(): never {
    throw new Error("Not ready")
  }
  function App() {
    const open = source(page)
    return (
      <>
        <section aria-label="Original location">{field}</section>
        {open && (
          <div>
            {field}
            <Broken />
          </div>
        )}
      </>
    )
  }
  show(() => <App />)
  field.focus()
  expect(() => page.set(true)).toThrow("Not ready")
  expect(field.parentElement).toBe(screen.getByRole("region"))
  expect(document.activeElement).toBe(field)
})

it("revalidates a newly read dependency before its first subscription commits", () => {
  const reveal = store(false)
  const title = store("First")
  function label(value: string) {
    if (value === "First") title.set("Latest")
    return value
  }
  function Page() {
    const visible = source(reveal)
    const text = source(title)
    return <output>{visible ? label(text) : "Hidden"}</output>
  }
  show(() => <Page />)
  reveal.set(true)
  expect(screen.getByRole("status").textContent).toBe("Latest")
})

it("moves just the final row to the front while inserting a new run between retained rows", () => {
  const keys = store(["a", "b", "c", "d"])
  function Page() {
    const ids = source(keys)
    return (
      <ul>
        {ids.map((id) => (
          <li key={id}>{id}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const [a, b, c, d] = screen.getAllByRole("listitem")
  const changes = new MutationObserver(() => {})
  changes.observe(screen.getByRole("list"), { childList: true })
  keys.set(["d", "a", "x", "y", "b", "c"])
  const removed = changes.takeRecords().flatMap((record) => [...record.removedNodes])
  changes.disconnect()
  expect(removed).toHaveLength(1)
  expect(removed[0]).toBe(d)
  const rows = screen.getAllByRole("listitem")
  expect(rows.map((node) => node.textContent)).toEqual(keys.get())
  expect(rows[0]).toBe(d)
  expect(rows[1]).toBe(a)
  expect(rows[4]).toBe(b)
  expect(rows[5]).toBe(c)
})

it("inserts runs around retained fields and keeps a moved field's selection and live label", () => {
  const keys = store(["b", "d"])
  const label = store("Note")
  const connected: string[] = []
  function inserted(node: HTMLInputElement) {
    if (node.isConnected) connected.push(node.value)
  }
  function Page() {
    const ids = source(keys)
    const prefix = source(label)
    return (
      <section aria-label="Notes">
        {ids.map((id) => (
          <input key={id} ref={inserted} aria-label={prefix + " " + id} value={"Text " + id} />
        ))}
      </section>
    )
  }
  show(() => <Page />)
  const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Note b" })
  field.focus()
  field.setSelectionRange(1, 4, "backward")
  const order = ["a", "c", "d", "e", "f", "b", "g", "h"]
  keys.set(order)
  expect(screen.getAllByRole<HTMLInputElement>("textbox").map((node) => node.value)).toEqual(
    order.map((id) => "Text " + id),
  )
  expect(connected).toEqual(["b", "d", "a", "c", "e", "f", "g", "h"].map((id) => "Text " + id))
  label.set("Draft")
  keys.set(["h", "b"])
  expect(screen.getByRole("textbox", { name: "Draft b" })).toBe(field)
  expect(screen.getByRole("textbox", { name: "Draft h" })).toBeDefined()
  expect(document.activeElement).toBe(field)
  expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([
    1,
    4,
    "backward",
  ])
})

it("leaves a borrowed field in place when a later row fails", () => {
  const keys = store<string[]>([])
  const field = document.createElement("input")
  field.setAttribute("aria-label", "Title")
  function Borrowed({ id }: { id: string }) {
    if (id === "broken") throw new Error("Missing field")
    return field
  }
  function Page() {
    const ids = source(keys)
    return (
      <>
        <section aria-label="Original">{field}</section>
        <section aria-label="New">
          {ids.map((id) => (
            <Borrowed key={id} id={id} />
          ))}
        </section>
      </>
    )
  }
  show(() => <Page />)
  field.focus()
  expect(() => keys.set(["title", "broken"])).toThrow("Missing field")
  expect(field.parentElement).toBe(screen.getByRole("region", { name: "Original" }))
  expect(document.activeElement).toBe(field)
  keys.set(["title"])
  expect(field.parentElement).toBe(screen.getByRole("region", { name: "New" }))
})

it("replaces, clears and repopulates rows in the same list", () => {
  const keys = store(["A", "B", "C"])
  function Page() {
    const ids = source(keys)
    return (
      <ul>
        {ids.map((id) => (
          <li key={id}>{id}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const list = screen.getByRole("list")
  const labels = () => screen.queryAllByRole("listitem").map((row) => row.textContent)
  keys.set(["D", "E"])
  expect(labels()).toEqual(["D", "E"])
  keys.set([])
  expect(labels()).toEqual([])
  keys.set(["F", "G"])
  expect(screen.getByRole("list")).toBe(list)
  expect(labels()).toEqual(["F", "G"])
})

it("releases a shared binding acquired after its row was inserted", () => {
  const rows = store([
    { id: "A", shared: false },
    { id: "B", shared: false },
  ])
  const title = store("Draft")
  function Page() {
    const items = source(rows)
    const label = source(title)
    return (
      <ul>
        {items.map((item) => (
          <li key={item.id}>{item.shared ? label : item.id}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const a = screen.getByText("A")
  const b = screen.getByText("B")
  rows.set([
    { id: "A", shared: true },
    { id: "B", shared: false },
  ])
  title.set("Revised")
  expect(screen.getByText("Revised")).toBe(a)
  rows.set([{ id: "B", shared: false }])
  title.set("Latest")
  expect(a.isConnected).toBe(false)
  expect(a.textContent).toBe("Revised")
  expect(screen.getByRole("listitem")).toBe(b)
})

it("finishes a replacement after a row cleanup fails and releases each row once", () => {
  const keys = store(["A", "B"])
  const events: string[] = []
  function Row({ id }: { id: string }) {
    onDispose(() => {
      events.push("remove " + id)
      if (id === "A") throw new Error("Cannot close A")
    })
    return <li ref={() => events.push("show " + id)}>{id}</li>
  }
  function Page() {
    const ids = source(keys)
    return (
      <ul>
        {ids.map((id) => (
          <Row key={id} id={id} />
        ))}
      </ul>
    )
  }
  const close = show(() => <Page />)
  expect(() => keys.set(["C"])).toThrow(AggregateError)
  expect(screen.getByRole("listitem").textContent).toBe("C")
  close()
  expect(events).toEqual(["show A", "show B", "remove A", "remove B", "show C", "remove C"])
})

it("reveals the latest label when a retained row first reads its value during a batch", () => {
  const rows = store([{ id: "A", label: "Initial" }])
  const visible = store(false)
  function Page() {
    const items = source(rows)
    const expanded = source(visible)
    return (
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            {item.id}
            {expanded && <span>{item.label}</span>}
          </li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const row = screen.getByRole("listitem")
  rows.set([{ id: "A", label: "Hidden" }])
  expect(row.textContent).toBe("A")
  batch(() => {
    visible.set(true)
    rows.set([{ id: "A", label: "Current" }])
  })
  expect(row.textContent).toBe("ACurrent")
  rows.set([{ id: "A", label: "Later" }])
  expect(screen.getByRole("listitem")).toBe(row)
  expect(row.textContent).toBe("ALater")
})

it("keeps nested row labels live when the inner item shadows a key", () => {
  const groups = store([{ id: "Fruit", children: [{ index: 1, id: "Apple" }] }])
  function Page() {
    const rows = source(groups)
    return (
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            {row.id}
            {row.children.map((row) => (
              <button key={row.index}>{row.id}</button>
            ))}
          </li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const button = screen.getByRole("button", { name: "Apple" })
  groups.set([{ id: "Fruit", children: [{ index: 1, id: "Pear" }] }])
  expect(screen.getByRole("button", { name: "Pear" })).toBe(button)
})

it("keeps a plain row focused while removing a sibling that acquired a listener", () => {
  const keys = store(["A", "B", "C"])
  const picks: string[] = []
  function Page() {
    const ids = source(keys)
    return (
      <section aria-label="Actions">
        {ids.map((id) => (
          <button key={id}>{id}</button>
        ))}
        {ids.map((id) => (
          <button key={id} value={id} onClick={(event) => picks.push(event.currentTarget.value)}>
            Pick {id}
          </button>
        ))}
      </section>
    )
  }
  show(() => <Page />)
  const plain = screen.getByRole("button", { name: "B" })
  const removed = screen.getByRole("button", { name: "Pick A" })
  plain.focus()
  fireEvent.click(removed)
  keys.set(["C", "B"])
  expect(screen.getByRole("button", { name: "B" })).toBe(plain)
  expect(document.activeElement).toBe(plain)
  fireEvent.click(removed)
  click("Pick B")
  expect(picks).toEqual(["A", "B"])
})

it("discards plain candidate rows and runs refs only for a successful replacement", () => {
  const keys = store(["Old"])
  const attached: string[] = []
  function attach(node: HTMLLIElement) {
    attached.push(node.textContent!)
  }
  function check(ids: string[]) {
    if (ids.includes("Invalid")) throw new Error("Cannot finish")
    return ids.length
  }
  function Page() {
    const ids = source(keys)
    return (
      <>
        <ul>
          {ids.map((id) => (
            <li key={id} ref={attach}>
              {id}
            </li>
          ))}
        </ul>
        <output>{check(ids)}</output>
      </>
    )
  }
  const close = show(() => <Page />)
  const old = screen.getByRole("listitem")
  expect(() => keys.set(["New", "Invalid"])).toThrow("Cannot finish")
  expect(screen.getByRole("listitem")).toBe(old)
  expect(attached).toEqual(["Old"])
  keys.set(["New"])
  expect(screen.getByRole("listitem").textContent).toBe("New")
  expect(attached).toEqual(["Old", "New"])
  close()
  expect(screen.queryByRole("list")).toBeNull()
})

it("creates literal key text and retains distinct numeric and string keys through moves", () => {
  const markup = "<b>Tea & coffee</b>"
  const keys = store<(string | number)[]>([0, "", markup, "0"])
  function Page() {
    const ids = source(keys)
    return (
      <ul>
        {ids.map((id) => (
          <li key={id}>{id}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const rows = () => screen.getAllByRole("listitem")
  const initial = rows()
  expect(initial.map((row) => row.textContent)).toEqual(["0", "", markup, "0"])
  expect(initial[1]!.firstChild?.nodeType).toBe(Node.TEXT_NODE)
  expect(initial[2]!.childElementCount).toBe(0)
  keys.set(["0", -1, 0, markup])
  const moved = rows()
  expect(moved.map((row) => row.textContent)).toEqual(["0", "-1", "0", markup])
  expect(moved[0]).toBe(initial[3])
  expect(moved[2]).toBe(initial[0])
  expect(moved[3]).toBe(initial[2])
  expect(initial[1]!.isConnected).toBe(false)
})

it("keeps literal row attributes while labels and dynamic attributes change", () => {
  const choices = store([{ id: 1, label: "Tea" }])
  function Page() {
    const rows = source(choices)
    return (
      <div role="list">
        {rows.map((row) => (
          <div key={row.id} role="listitem" class="option" aria-label="Food &amp; drink">
            {row.label}
          </div>
        ))}
        {rows.map((row) => (
          <button key={row.id} class="option" aria-label={row.label}>
            {row.label}
          </button>
        ))}
      </div>
    )
  }
  show(() => <Page />)
  const item = screen.getByRole("listitem", { name: "Food & drink" })
  const button = screen.getByRole("button", { name: "Tea" })
  choices.set([{ id: 1, label: "Coffee" }])
  expect(screen.getByRole("listitem", { name: "Food & drink" })).toBe(item)
  expect(item.textContent).toBe("Coffee")
  expect(item.className).toBe("option")
  expect(screen.getByRole("button", { name: "Coffee" })).toBe(button)

  item.classList.add("selected")
  choices.set([
    { id: 1, label: "Coffee" },
    { id: 2, label: "Tea" },
  ])
  const added = screen.getAllByRole("listitem", { name: "Food & drink" })[1]!
  expect(added.className).toBe("option")
  expect(added.textContent).toBe("Tea")
  expect(item.classList.contains("selected")).toBe(true)
})

it("detaches a complete group intact and updates the retained group in place", () => {
  const groups = store([
    { name: "Fruit", items: ["Apple", "Pear"] },
    { name: "Drinks", items: [] },
  ])
  function Page() {
    const rows = source(groups)
    return (
      <main>
        {rows.map((row) => (
          <ul key={row.name} aria-label={row.name}>
            {row.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ))}
      </main>
    )
  }
  show(() => <Page />)
  const fruit = screen.getByRole("list", { name: "Fruit" })
  const drinks = screen.getByRole("list", { name: "Drinks" })
  const apple = screen.getByText("Apple")
  groups.set([groups.get()[0]!, { name: "Drinks", items: ["Tea", "Coffee"] }])
  const tea = screen.getByText("Tea")
  groups.set([{ name: "Drinks", items: ["Water"] }])
  expect(screen.getByRole("list")).toBe(drinks)
  expect(screen.getByRole("listitem").textContent).toBe("Water")
  expect(tea.parentNode).toBeNull()
  expect(fruit.isConnected).toBe(false)
  expect(apple.parentNode).toBe(fruit)
  expect(fruit.textContent).toBe("ApplePear")
  groups.set([])
  expect(screen.queryByRole("list")).toBeNull()
  expect(drinks.textContent).toBe("Water")
})

it("clears a referenced list when its whole root closes", () => {
  const values = store(["Apple", "Pear"])
  let list: HTMLUListElement | undefined
  function Fruit() {
    const items = source(values)
    return (
      <ul
        ref={(node) => {
          list = node
        }}
      >
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    )
  }
  const close = show(() => <Fruit />)
  expect(screen.getAllByRole("listitem")).toHaveLength(2)
  close()
  expect(list?.childElementCount).toBe(0)
  expect(list?.isConnected).toBe(false)
})

it("clears referenced groups and releases listeners before detaching interactive groups", () => {
  const groups = store([{ id: "Choices", items: ["Tea", "Coffee"] }])
  const refs: HTMLElement[] = []
  const picks: string[] = []
  function Page() {
    const rows = source(groups)
    return (
      <main>
        {rows.map((row) => (
          <ul key={row.id} ref={(node) => refs.push(node)}>
            {row.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ))}
        {rows.map((row) => (
          <section key={row.id} aria-label={row.id} onClick={() => picks.push(row.id)}>
            {row.items.map((item) => (
              <button key={item}>{item}</button>
            ))}
          </section>
        ))}
      </main>
    )
  }
  show(() => <Page />)
  const tea = screen.getByRole("button", { name: "Tea" })
  const choices = screen.getByRole("region", { name: "Choices" })
  fireEvent.click(tea)
  groups.set([])
  expect(screen.queryByRole("button")).toBeNull()
  expect(refs[0]!.textContent).toBe("")
  expect(choices.textContent).toBe("")
  fireEvent.click(choices)
  expect(picks).toEqual(["Choices"])
})

it("keeps the focused list when a later group rejects a replacement", () => {
  const groups = store([{ id: "Original", options: ["Tea"] }])
  const attached: string[] = []
  function Page() {
    const rows = source(groups)
    return (
      <main>
        {rows.map((row) => (
          <section
            key={row.id}
            aria-label={row.id}
            ref={(node) => attached.push(node.textContent!)}
          >
            {row.options.map((name) => (
              <button key={name} class="option">
                {name}
              </button>
            ))}
          </section>
        ))}
      </main>
    )
  }
  show(() => <Page />)
  const tea = screen.getByRole("button", { name: "Tea" })
  tea.focus()
  const drinks = { id: "Drinks", options: ["Coffee", "Water"] }
  expect(() => groups.set([drinks, { id: "Fruit", options: ["Pear", "Pear"] }])).toThrow(
    "Duplicate row key",
  )
  expect(document.activeElement).toBe(tea)
  expect(screen.getByRole("button")).toBe(tea)
  expect(attached).toEqual(["Tea"])
  groups.set([drinks])
  expect(screen.getAllByRole("button").map((node) => node.textContent)).toEqual(["Coffee", "Water"])
  expect(attached).toEqual(["Tea", "CoffeeWater"])
})

it("keeps the committed rows and their labels after a duplicate key aborts a reorder", () => {
  const items = store([
    { id: 0, label: "Tea" },
    { id: 1, label: "Coffee" },
  ])
  function Page() {
    const choices = source(items)
    return (
      <ul>
        {choices.map((choice) => (
          <li key={choice.id}>{choice.label}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const tea = screen.getByText("Tea")
  const coffee = screen.getByText("Coffee")
  expect(() =>
    items.set([
      { id: 1, label: "Iced coffee" },
      { id: 2, label: "Juice" },
      { id: 1, label: "Espresso" },
    ]),
  ).toThrow("Duplicate row key: 1")
  const labels = () => screen.getAllByRole("listitem").map((row) => row.textContent)
  expect(labels()).toEqual(["Tea", "Coffee"])
  items.set([
    { id: 1, label: "Iced coffee" },
    { id: 2, label: "Juice" },
    { id: 0, label: "Green tea" },
  ])
  expect(labels()).toEqual(["Iced coffee", "Juice", "Green tea"])
  expect(screen.getByText("Iced coffee")).toBe(coffee)
  expect(screen.getByText("Green tea")).toBe(tea)
  items.set([{ id: 1, label: "Espresso" }])
  expect(screen.getByRole("listitem")).toBe(coffee)
  expect(coffee.textContent).toBe("Espresso")
  expect(tea.isConnected).toBe(false)
})

it("updates the original text nodes only after the whole list succeeds", () => {
  const items = store<{ id: number; label: string | null | number | Node }[]>([
    { id: 1, label: null },
    { id: 2, label: "Second" },
  ])
  function Page() {
    const choices = source(items)
    return (
      <ul>
        {choices.map((choice) => (
          <li key={choice.id}>{choice.label}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const rows = () => screen.getAllByRole("listitem")
  const [first, second] = rows()
  const text = first!.firstChild
  expect(text?.nodeType).toBe(Node.TEXT_NODE)
  expect(() =>
    items.set([
      { id: 2, label: "Changed" },
      { id: 1, label: document.createElement("b") },
    ]),
  ).toThrow("Use a JSX conditional")
  expect(rows().map((row) => row.textContent)).toEqual(["", "Second"])
  items.set([
    { id: 2, label: 0 },
    { id: 1, label: "<i>First</i>" },
  ])
  expect(rows().map((row) => row.textContent)).toEqual(["0", "<i>First</i>"])
  expect(rows()[0]).toBe(second)
  expect(rows()[1]).toBe(first)
  expect(first!.firstChild).toBe(text)
  expect(first!.childElementCount).toBe(0)
})

it("keeps the first row subscribed as other rows start and stop reading the same field", () => {
  const title = store("Tea")
  const items = store([{ id: 1, shared: true }])
  function Page() {
    const label = source(title)
    const rows = source(items)
    return (
      <ul>
        {rows.map((row) => (
          <li key={row.id}>{row.shared ? label : "Private"}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const first = screen.getByText("Tea")
  items.set([
    { id: 1, shared: true },
    { id: 2, shared: true },
  ])
  title.set("Coffee")
  expect(screen.getAllByText("Coffee")).toHaveLength(2)
  items.set([
    { id: 2, shared: false },
    { id: 1, shared: true },
  ])
  title.set("Juice")
  expect(screen.getByText("Juice")).toBe(first)
  expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
    "Private",
    "Juice",
  ])
})

it("validates the shared prefix when a late key changes, then recovers in order", () => {
  const keys = store(["A", "B", "C", "D"])
  function Page() {
    const ids = source(keys)
    return (
      <ul>
        {ids.map((id) => (
          <li key={id}>{id}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const rows = () => screen.getAllByRole("listitem")
  const original = rows()
  expect(() => keys.set(["A", "B", "C", "A"])).toThrow("Duplicate row key: A")
  expect(rows().map((row) => row.textContent)).toEqual(["A", "B", "C", "D"])
  keys.set(["A", "B", "D", "C"])
  const moved = rows()
  for (const [i, position] of [0, 1, 3, 2].entries()) expect(moved[i]).toBe(original[position])
})

it("keeps sparse edits when later keys move and publishes none on a late duplicate", () => {
  const apple = { id: 1, label: "Apple" }
  const pear = { id: 2, label: "Pear" }
  const orange = { id: 3, label: "Orange" }
  const items = store([apple, pear, orange])
  function Page() {
    const choices = source(items)
    return (
      <ul>
        {choices.map((choice) => (
          <li key={choice.id}>{choice.label}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const rows = () => screen.getAllByRole("listitem")
  const labels = () => rows().map((row) => row.textContent)
  const original = rows()
  const changed = { ...apple, label: "Cider" }
  expect(() => items.set([changed, pear, apple])).toThrow("Duplicate row key: 1")
  expect(labels()).toEqual(["Apple", "Pear", "Orange"])
  items.set([changed, orange, { ...pear, label: "Juice" }])
  expect(labels()).toEqual(["Cider", "Orange", "Juice"])
  for (const [i, position] of [0, 2, 1].entries()) expect(rows()[i]).toBe(original[position])
  items.set([apple, orange, pear])
  expect(labels()).toEqual(["Apple", "Orange", "Pear"])
})

it("stops at the first duplicate numeric key, then reuses the last committed positions", () => {
  const zero = { id: 0 }
  const unknown = { id: NaN }
  const items = store<(typeof zero)[]>([])
  function Page() {
    const rows = source(items)
    return (
      <ul>
        {rows.map((row) => (
          <li key={row.id}>{row.id}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const unreachable = {
    get id(): number {
      throw new Error("Read past duplicate")
    },
  }
  expect(() => items.set([unknown, unknown, unreachable])).toThrow("Duplicate row key: NaN")
  expect(screen.queryByRole("listitem")).toBeNull()
  items.set([zero, unknown])
  const original = screen.getAllByRole("listitem")
  expect(() => items.set([zero, { id: -0 }, unreachable])).toThrow("Duplicate row key: 0")
  items.set([unknown, zero])
  const moved = screen.getAllByRole("listitem")
  expect(moved[0]).toBe(original[1])
  expect(moved[1]).toBe(original[0])
})

it("checks keys even when a new array reuses every item", () => {
  const first = { id: 1, label: "First" }
  const second = { id: 2, label: "Second" }
  const items = store([first, second])
  function Page() {
    const rows = source(items)
    return (
      <ul>
        {rows.map((row) => (
          <li key={row.id}>{row.label}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const original = screen.getByText("Second")
  second.id = 1
  expect(() => items.set([first, second])).toThrow("Duplicate row key: 1")
  expect(screen.getByText("Second")).toBe(original)
  second.id = 3
  items.set([first, second])
  expect(screen.getByText("Second")).not.toBe(original)
})

it("prepares reordered branches before their children when a shared input also changes", () => {
  const initial = Array.from({ length: 12 }, (_, id) => ({ id, label: "Item " + id }))
  const items = store(initial)
  const currency = store("EUR")
  function format(label: string, unit: string) {
    if (!label) throw new Error("Read a hidden row")
    return label + " " + unit
  }
  function Page() {
    const rows = source(items)
    const unit = source(currency)
    return (
      <ul>
        {rows.map((row) => (
          <li key={row.id}>{row.label && <span>{format(row.label, unit)}</span>}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const first = screen.getByText("Item 0 EUR")
  const next = initial.toReversed().map(({ id }) => ({ id, label: id % 2 ? "" : "New " + id }))
  batch(() => {
    currency.set("USD")
    items.set(next)
  })
  const labels = () => screen.getAllByRole("listitem").map((row) => row.textContent)
  expect(labels()).toEqual(next.map(({ label }) => label && label + " USD"))
  expect(screen.getByText("New 0 USD")).toBe(first)
  items.set(initial)
  expect(labels()).toEqual(initial.map(({ label }) => label + " USD"))
})

it("commits dependency changes even when a row keeps the same text", () => {
  const title = store("Tea")
  const items = store([{ id: 1, useTitle: false, name: "Tea" }])
  function Page() {
    const rows = source(items)
    const label = source(title)
    return (
      <ul>
        {rows.map((row) => (
          <li key={row.id}>{row.useTitle ? label : row.name}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const row = screen.getByText("Tea")
  items.set([{ id: 1, useTitle: true, name: "Coffee" }])
  title.set("Coffee")
  expect(row.textContent).toBe("Coffee")
  items.set([{ id: 1, useTitle: false, name: "Coffee" }])
  title.set("Other")
  expect(row.textContent).toBe("Coffee")
  items.set([{ id: 1, useTitle: false, name: "Water" }])
  expect(screen.getByText("Water")).toBe(row)
})

it("tracks the selected shared price when a row adds and drops a discount", () => {
  const product = { id: 1, wholesale: false, sale: false }
  const products = store([product])
  const retail = store(10)
  const wholesale = store(10)
  const discount = store(0)
  function Shop() {
    const rows = source(products)
    const regular = source(retail)
    const bulk = source(wholesale)
    const saving = source(discount)
    return (
      <ul>
        {rows.map((row) => (
          <li key={row.id}>{(row.wholesale ? bulk : regular) - (row.sale ? saving : 0)}</li>
        ))}
      </ul>
    )
  }
  show(() => <Shop />)
  const price = screen.getByRole("listitem")
  expect(price.textContent).toBe("10")
  products.set([{ ...product, wholesale: true }])
  wholesale.set(9)
  expect(price.textContent).toBe("9")
  products.set([{ ...product, wholesale: true, sale: true }])
  discount.set(2)
  expect(price.textContent).toBe("7")
  batch(() => {
    products.set([product])
    retail.set(7)
  })
  discount.set(3)
  wholesale.set(5)
  expect(price.textContent).toBe("7")
  retail.set(8)
  expect(screen.getByText("8")).toBe(price)
})

it("retries a failed batch of shared prices when only one input recovers", () => {
  const items = store([
    { id: 1, price: 4 },
    { id: 2, price: 7 },
  ])
  const fee = store(1)
  const currency = store("EUR")
  function unit(text: string) {
    if (!text) throw new Error("Missing currency")
    return text
  }
  function Shop() {
    const rows = source(items)
    const extra = source(fee)
    const code = source(currency)
    return (
      <>
        <ul>
          {rows.map((row) => (
            <li key={row.id}>{row.price + extra}</li>
          ))}
        </ul>
        <output>{unit(code)}</output>
      </>
    )
  }
  show(() => <Shop />)
  const prices = () => screen.getAllByRole("listitem").map((row) => row.textContent)
  expect(() =>
    batch(() => {
      fee.set(2)
      items.set([
        { id: 2, price: 8 },
        { id: 1, price: 5 },
      ])
      currency.set("")
    }),
  ).toThrow("Missing currency")
  expect(prices()).toEqual(["5", "8"])
  expect(screen.getByRole("status").textContent).toBe("EUR")
  currency.set("USD")
  expect(prices()).toEqual(["10", "7"])
  expect(screen.getByRole("status").textContent).toBe("USD")
  fee.set(3)
  expect(prices()).toEqual(["11", "8"])
})

it("commits equal selections with new dependencies and retries discarded values", () => {
  const local = store("Tea")
  const remote = store("Tea")
  const online = store(false)
  const valid = store(true)
  function format(text: string, ready: boolean) {
    if (!ready) throw new Error("Missing price")
    return text.toUpperCase()
  }
  function Page() {
    const saved = source(remote)
    const draft = source(local)
    const useSaved = source(online)
    const ready = source(valid)
    const name = useSaved ? saved : draft
    const title = format(name, ready)
    return (
      <output>
        {name} / {title}
      </output>
    )
  }
  show(() => <Page />)
  const output = screen.getByRole("status")
  online.set(true)
  local.set("Ignored")
  expect(output.textContent).toBe("Tea / TEA")
  expect(() =>
    batch(() => {
      remote.set("Coffee")
      valid.set(false)
    }),
  ).toThrow("Missing price")
  expect(output.textContent).toBe("Tea / TEA")
  valid.set(true)
  expect(output.textContent).toBe("Coffee / COFFEE")
})

it("tracks a calculation only between its first and last live readers", () => {
  const title = store("Tea")
  const visible = store(0)
  const reads: string[] = []
  function format(value: string) {
    reads.push(value)
    return value.toUpperCase()
  }
  function Page() {
    const name = source(title)
    const count = source(visible)
    const label = format(name)
    return (
      <>
        {count > 0 && <p>{label}</p>}
        {count > 1 && <output>{label}</output>}
      </>
    )
  }
  show(() => <Page />)
  title.set("Coffee")
  expect(reads).toEqual([])
  visible.set(2)
  expect(screen.getAllByText("COFFEE")).toHaveLength(2)
  visible.set(1)
  title.set("Milk")
  expect(screen.getByText("MILK")).toBeDefined()
  visible.set(0)
  title.set("Water")
  expect(reads).toEqual(["Coffee", "Milk"])
  visible.set(1)
  expect(screen.getByText("WATER")).toBeDefined()
  expect(reads).toEqual(["Coffee", "Milk", "Water"])
})

it("only reports a failed calculation if the updated branch still needs it", () => {
  const title = store("Tea")
  const visible = store(true)
  function format(value: string) {
    if (!value) throw new Error("Missing title")
    return value.toUpperCase()
  }
  function Page() {
    const name = source(title)
    const open = source(visible)
    const label = format(name)
    return <output>{open ? label : "Hidden"}</output>
  }
  show(() => <Page />)
  const output = screen.getByRole("status")
  expect(() => title.set("")).toThrow("Missing title")
  expect(output.textContent).toBe("TEA")
  visible.set(false)
  expect(output.textContent).toBe("Hidden")
  title.set("Coffee")
  visible.set(true)
  expect(output.textContent).toBe("COFFEE")
})

it("shares inline lookups across keyed rows and follows the current group", () => {
  const prices = store([5, 5])
  let lookups = 0
  const active = store({
    get id() {
      lookups++
      return 0
    },
  })
  const items = store(["Tea", "Coffee"])
  const calls: string[] = []
  function format(item: string, price: number) {
    calls.push(item)
    return item + " " + price
  }
  function Page() {
    const values = source(prices)
    const group = source(active)
    const names = source(items)
    return (
      <ul>
        {names.map((name) => (
          <li key={name} title={String(values[group.id] ?? 0)}>
            {format(name, values[group.id] ?? 0)}
          </li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const tea = screen.getByText("Tea 5")
  expect(lookups).toBe(1)
  calls.length = 0
  active.set({ id: 1 })
  prices.set([7, 5])
  expect(calls).toEqual([])
  batch(() => {
    items.set(["Coffee", "Tea", "Water"])
    prices.set([7, 8])
  })
  expect(screen.getByText("Tea 8")).toBe(tea)
  expect(tea.title).toBe("8")
  expect(screen.getByText("Water 8")).toBeDefined()
  expect(calls.sort()).toEqual(["Coffee", "Tea", "Water"])
  items.set([])
  prices.set([])
  items.set(["Milk"])
  expect(screen.getByText("Milk 0")).toBeDefined()
  prices.set([2, 4])
  expect(screen.getByText("Milk 4")).toBeDefined()
})

it("skips unchanged inline arguments in attributes and preserves method receivers", () => {
  const calls: string[] = []
  const account = {
    name: "Ada",
    label() {
      calls.push("label")
      return this.name.toUpperCase()
    },
  }
  const state = store({ account, note: "A" })
  function title(value: string) {
    calls.push("title")
    return "Open " + value
  }
  function Page() {
    const data = source(state)
    return (
      <button title={title(data.account.name)}>
        {data.account.label()} {data.note}
      </button>
    )
  }
  show(() => <Page />)
  const button = screen.getByRole("button", { name: "ADA A" })
  calls.length = 0
  state.set({ account, note: "B" })
  expect(screen.getByRole("button", { name: "ADA B" })).toBe(button)
  expect(calls).toEqual([])
  state.set({ account: { ...account, name: "Grace" }, note: "B" })
  expect(screen.getByRole("button", { name: "GRACE B" })).toHaveProperty("title", "Open Grace")
  expect(calls.sort()).toEqual(["label", "title"])
})

it("keeps row indices local, skips hidden lookups and retains the last valid labels on failure", () => {
  const items = store([{ id: 0 }, { id: 1 }])
  const data = store<{ current?: { price: number }; values: number[] }>({ values: [5, 6] })
  const open = store(false)
  function format(value: number) {
    if (value < 0) throw new Error("Missing price")
    return "Price " + value
  }
  function Page() {
    const rows = source(items)
    const prices = source(data)
    const shared = source(open)
    return (
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            {shared ? format(prices.current!.price) : format(prices.values[row.id]!)}
          </li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const tea = screen.getByText("Price 5")
  const coffee = screen.getByText("Price 6")
  items.set([{ id: 1 }, { id: 0 }])
  expect(screen.getAllByRole("listitem")).toEqual([coffee, tea])
  data.set({ current: { price: 7 }, values: [8, 9] })
  open.set(true)
  expect(screen.getAllByText("Price 7")).toHaveLength(2)
  expect(() => data.set({ current: { price: -1 }, values: [8, 9] })).toThrow("Missing price")
  expect(screen.getAllByText("Price 7")).toHaveLength(2)
  batch(() => {
    open.set(false)
    data.set({ values: [10, 11] })
  })
  expect(tea.textContent).toBe("Price 10")
  expect(coffee.textContent).toBe("Price 11")
})

it("updates only readers of changed prices and switches keys even at equal prices", () => {
  const tea = { id: "Tea", group: 0 }
  const milk = { id: "Milk", group: 0 }
  const items = store([tea, milk])
  const prices = store([1, 1])
  const calls: string[] = []
  function format(name: string, value: number) {
    calls.push(name)
    return name + " " + value
  }
  function Page() {
    const rows = source(items)
    const values = source(prices)
    return (
      <ul>
        {rows.map((row) => (
          <li key={row.id}>{format(row.id, values[row.group]!)}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const first = screen.getByText("Tea 1")
  items.set([milk, { ...tea, group: 1 }])
  calls.length = 0
  prices.set([2, 1])
  expect(calls).toEqual(["Milk"])
  expect(screen.getByText("Milk 2")).toBeDefined()
  expect(screen.getByText("Tea 1")).toBe(first)
  calls.length = 0
  prices.set([2, 1])
  expect(calls).toEqual([])
  batch(() => {
    items.set([tea, { id: "Coffee", group: 1 }])
    prices.set([3, 4])
  })
  expect(screen.getByText("Tea 3")).toBe(first)
  expect(screen.getByText("Coffee 4")).toBeDefined()
  expect(calls.sort()).toEqual(["Coffee", "Tea"])
})

it("reads each active key once and releases the last reader on removal", () => {
  const reads: string[] = []
  function table(price: number) {
    return {
      get tea() {
        reads.push("tea")
        return price
      },
      get milk() {
        reads.push("milk")
        return price + 1
      },
    }
  }
  const prices = store(table(1))
  const tea = { id: 0, name: "tea" } as const
  const milk = { id: 1, name: "milk" } as const
  const items = store([tea, milk, { ...tea, id: 2 }])
  function Page() {
    const values = source(prices)
    const rows = source(items)
    return (
      <ul>
        {rows.map((item) => (
          <li key={item.id}>{values[item.name]}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  expect(reads).toEqual(["tea", "milk"])
  items.set([milk])
  reads.length = 0
  prices.set(table(3))
  expect(screen.getByText("4")).toBeDefined()
  expect(reads).toEqual(["milk"])
  items.set([])
  prices.set(table(5))
  expect(reads).toEqual(["milk"])
  items.set([tea])
  expect(screen.getByText("5")).toBeDefined()
})

it("reconnects a dormant price prop to the latest table", () => {
  const prices = store([1, 2])
  const open = store(true)
  const items = [{ id: 1 }]
  function Price({ value, visible }: { value: number; visible: boolean }) {
    return <output>{visible ? value : "Hidden"}</output>
  }
  function Page() {
    const values = source(prices)
    const shown = source(open)
    return (
      <section>
        {items.map((item) => (
          <Price key={item.id} value={values[item.id]!} visible={shown} />
        ))}
      </section>
    )
  }
  show(() => <Page />)
  const output = screen.getByRole("status")
  expect(output.textContent).toBe("2")
  open.set(false)
  prices.set([1, 3])
  expect(output.textContent).toBe("Hidden")
  open.set(true)
  expect(output.textContent).toBe("3")
  prices.set([1, 4])
  expect(output.textContent).toBe("4")
})

it("retries failed price getters only for keys that still have readers", () => {
  function table(valid: boolean) {
    return {
      get tea() {
        if (!valid) throw new Error("Missing tea")
        return 2
      },
      milk: valid ? 3 : 4,
    }
  }
  const prices = store(table(true))
  const items = store<("tea" | "milk")[]>(["tea", "milk"])
  function Page() {
    const values = source(prices)
    const names = source(items)
    return (
      <ul>
        {names.map((name) => (
          <li key={name}>
            {name} {values[name]}
          </li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  expect(() => prices.set(table(false))).toThrow("Missing tea")
  expect(screen.getByText("milk 3")).toBeDefined()
  batch(() => {
    items.set(["milk"])
    prices.set(table(false))
  })
  expect(screen.getByRole("listitem").textContent).toBe("milk 4")
  prices.set(table(true))
  expect(screen.getByRole("listitem").textContent).toBe("milk 3")
})

it("tracks row lookups in branch tests and nested property reads", () => {
  const items = [{ id: 0 }, { id: 1 }]
  const tea = { label: "Tea" }
  const milk = { label: "Milk" }
  const catalog = store<readonly ({ label: string } | undefined)[]>([tea, milk])
  const calls: string[] = []
  function visible(label: string | undefined) {
    calls.push(label ?? "empty")
    return !!label
  }
  function Page() {
    const products = source(catalog)
    return (
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            {visible(products[item.id]?.label) && <button>{products[item.id]!.label}</button>}
          </li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const button = screen.getByRole("button", { name: "Tea" })
  calls.length = 0
  catalog.set([tea])
  expect(calls).toEqual(["empty"])
  expect(screen.getByRole("button")).toBe(button)
  catalog.set([tea, milk])
  expect(screen.getByRole("button", { name: "Milk" })).toBeDefined()
})

it("discards a full table update before a separate row edit and retries from committed prices", () => {
  const ids = [0, 1, 2]
  const prices = store<(string | undefined)[]>(["A", "B", "C"])
  const label = store("Price")
  function format(prefix: string, value: string | undefined) {
    if (value === "invalid") throw new Error("Missing price")
    return prefix + " " + (value ?? "pending")
  }
  function Page() {
    const values = source(prices)
    const prefix = source(label)
    return (
      <ul>
        {ids.map((id) => (
          <li key={id}>{format(prefix, values[id])}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const rows = screen.getAllByRole("listitem")
  const text = () => rows.map((row) => row.textContent)
  expect(() => prices.set([undefined, "Y", "invalid"])).toThrow("Missing price")
  expect(text()).toEqual(["Price A", "Price B", "Price C"])
  label.set("Total")
  expect(text()).toEqual(["Total A", "Total B", "Total C"])
  prices.set([undefined, "Y", "Z"])
  expect(text()).toEqual(["Total pending", "Total Y", "Total Z"])
  prices.set(["A", "B", "C"])
  expect(text()).toEqual(["Total A", "Total B", "Total C"])
})

it("updates each row once when two price tables enqueue the same readers out of order", () => {
  const items = [0, 1, 2, 3]
  const net = store([1, 2, 3, 4])
  const tax = store([0, 0, 0, 0])
  const totals: number[] = []
  function total(amount: number) {
    totals.push(amount)
    return amount
  }
  function Page() {
    const values = source(net)
    const fees = source(tax)
    return (
      <ul>
        {items.map((id) => (
          <li key={id}>{total(values[id]! + fees[id]!)}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  totals.length = 0
  batch(() => {
    net.set([10, 2, 30, 4])
    tax.set([1, 2, 3, 4])
  })
  expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
    "11",
    "4",
    "33",
    "8",
  ])
  expect(totals).toEqual([11, 4, 33, 8])
})

it("retains the text node without rewriting equivalent labels and follows the new input", () => {
  const alternate = store(false)
  const quantity = store(1)
  const label = store("1")
  function Page() {
    const useLabel = source(alternate)
    const amount = source(quantity)
    const name = source(label)
    const selected = useLabel ? name : amount
    return <output>{selected}</output>
  }
  show(() => <Page />)
  const output = screen.getByRole("status")
  const text = output.firstChild
  const changes = new MutationObserver(() => {})
  changes.observe(output, { characterData: true, subtree: true, childList: true })
  alternate.set(true)
  quantity.set(2)
  expect(output.textContent).toBe("1")
  expect(changes.takeRecords()).toHaveLength(0)
  label.set("2")
  expect(output.textContent).toBe("2")
  expect(output.firstChild).toBe(text)
  expect(changes.takeRecords()).toHaveLength(1)
  changes.disconnect()
})

it("commits sibling text and attribute changes in order before new refs run", () => {
  const title = store("Tea")
  const seen: string[] = []
  function Page() {
    const name = source(title)
    return (
      <section aria-label="Order">
        <output>{name}</output>
        <input aria-label={name} />
        <output>{name}</output>
        {name === "Milk" && (
          <button ref={(button) => seen.push(button.parentNode!.textContent!)}>Pay</button>
        )}
      </section>
    )
  }
  show(() => <Page />)
  const region = screen.getByRole("region", { name: "Order" })
  const changes = new MutationObserver(() => {})
  changes.observe(region, { subtree: true, attributes: true, characterData: true })
  title.set("Milk")
  expect(seen).toEqual(["MilkMilkPay"])
  expect(changes.takeRecords().map((r) => r.type)).toEqual([
    "characterData",
    "attributes",
    "characterData",
  ])
  changes.disconnect()
})

it("publishes price readers together with rows that also need a discount", () => {
  const tea = { id: "Tea", price: 0, member: false }
  const milk = { id: "Milk", price: 1, member: true }
  const items = store([tea, milk])
  const prices = store([5, 6])
  const discount = store(1)
  function Page() {
    const rows = source(items)
    const values = source(prices)
    const off = source(discount)
    return (
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            {row.id} {values[row.price]! - (row.member ? off : 0)}
          </li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const first = screen.getByText("Tea 5")
  const second = screen.getByText("Milk 5")
  batch(() => {
    prices.set([7, 9])
    discount.set(2)
  })
  expect(screen.getByText("Tea 7")).toBe(first)
  expect(screen.getByText("Milk 7")).toBe(second)
  items.set([milk])
  prices.set([8, 10])
  expect(screen.getByText("Milk 8")).toBe(second)
  expect(first.textContent).toBe("Tea 7")
  items.set([tea, milk])
  prices.set([9, 12])
  expect(screen.getByText("Tea 9")).not.toBe(first)
  expect(screen.getByText("Milk 10")).toBe(second)
})

it("discards the first price index when a later row fails to render", () => {
  const items = store<number[]>([])
  const prices = store([5, -1])
  function price(value: number) {
    if (value < 0) throw new Error("Missing price")
    return "Price " + value
  }
  function Page() {
    const rows = source(items)
    const values = source(prices)
    return (
      <ul>
        {rows.map((id) => (
          <li key={id}>{price(values[id]!)}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  expect(() => items.set([0, 1])).toThrow("Missing price")
  prices.set([6, 7])
  expect(screen.queryByRole("listitem")).toBeNull()
  items.set([0, 1])
  const first = screen.getByText("Price 6")
  prices.set([8, 9])
  expect(screen.getByText("Price 8")).toBe(first)
  expect(screen.getByText("Price 9")).toBeDefined()
})

it("releases a whole list of price readers when its branch closes", () => {
  const visible = store(true)
  const prices = store([2, 4])
  const items = [{ id: 0 }, { id: 1 }]
  const reads: number[][] = []
  function table(values: number[]) {
    reads.push(values)
    return values
  }
  function Page() {
    const open = source(visible)
    const input = source(prices)
    const values = table(input)
    return (
      <section>
        {open && (
          <ul>
            {items.map((item) => (
              <li key={item.id}>{"Price " + values[item.id]}</li>
            ))}
          </ul>
        )}
      </section>
    )
  }
  show(() => <Page />)
  const old = screen.getByText("Price 2")
  visible.set(false)
  prices.set([-1, -1])
  expect(screen.queryByRole("list")).toBeNull()
  expect(old.textContent).toBe("Price 2")
  prices.set([3, 5])
  expect(reads).toEqual([[2, 4]])
  visible.set(true)
  expect(screen.getByText("Price 3")).not.toBe(old)
  expect(screen.getByText("Price 5")).toBeDefined()
})

it("keeps each row's captured value when a formatter saves a callback", () => {
  const rows = store([
    { id: 1, title: "Tea" },
    { id: 2, title: "Milk" },
  ])
  const saved: (() => string)[] = []
  function label(read: () => string) {
    saved.push(read)
    return read()
  }
  function Page() {
    const items = source(rows)
    return (
      <ul>
        {items.map((item) => (
          <li key={item.id}>{label(() => item.title)}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const tea = screen.getByText("Tea")
  const milk = screen.getByText("Milk")
  rows.set([
    { id: 2, title: "Water" },
    { id: 1, title: "Coffee" },
  ])
  expect(screen.getByText("Water")).toBe(milk)
  expect(screen.getByText("Coffee")).toBe(tea)
  expect(saved.slice(0, 2).map((read) => read())).toEqual(["Tea", "Milk"])
})

it("commits row dependencies only when the whole list succeeds, even at equal text", () => {
  const items = store([
    { id: 1, price: 4 },
    { id: 2, price: 5 },
  ])
  const fixed = store(false)
  const tax = store(1)
  const fee = store(2)
  function price(value: number) {
    if (value < 0) throw new Error("Missing price")
    return "Total " + value
  }
  function Page() {
    const rows = source(items)
    const flat = source(fixed)
    const extra = source(tax)
    const shipping = source(fee)
    return (
      <ul>
        {rows.map((row) => (
          <li key={row.id}>{price(flat ? 7 : row.price + extra + shipping)}</li>
        ))}
      </ul>
    )
  }
  show(() => <Page />)
  const first = screen.getByText("Total 7")
  const second = screen.getByText("Total 8")
  fixed.set(true)
  items.set([
    { id: 1, price: 10 },
    { id: 2, price: -10 },
  ])
  expect(() => fixed.set(false)).toThrow("Missing price")
  expect(first.textContent).toBe("Total 7")
  expect(second.textContent).toBe("Total 7")
  fixed.set(true)
  batch(() => {
    items.set([
      { id: 2, price: 8 },
      { id: 1, price: 4 },
    ])
    fixed.set(false)
  })
  expect(screen.getByText("Total 7")).toBe(first)
  expect(screen.getByText("Total 11")).toBe(second)
  items.set([{ id: 1, price: 6 }])
  expect(first.textContent).toBe("Total 9")
  fee.set(3)
  expect(screen.getByRole("listitem")).toBe(first)
  expect(first.textContent).toBe("Total 10")
  expect(second.textContent).toBe("Total 11")
})
