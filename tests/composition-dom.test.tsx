// @vitest-environment happy-dom
/** @jsxImportSource @understudy-build/fsm/dom */
import { fireEvent, screen } from "@testing-library/dom"
import * as f from "@understudy-build/fsm"
import { child } from "@understudy-build/fsm/compose"
import { actor, Fragment, machine, mount, onDispose, source } from "@understudy-build/fsm/dom"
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
  {
    active: f.on(f.data<number>, {
      increment: f.to("active", (n, payload: void) => (payload === undefined ? n + 1 : -1)),
    }),
  },
)
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }))

it("renews direct child actions without passing the browser event as a payload", () => {
  const panel = f.machine("open", { open: { count: child(counter) } })
  function Page() {
    const view = machine(panel)
    const count = view.children.count
    return <>{count && <button onClick={count.send.increment}>Count {count.data}</button>}</>
  }
  show(() => <Page />)
  const button = screen.getByRole("button", { name: "Count 0" })
  fireEvent.click(button)
  fireEvent.click(button)
  expect(screen.getByRole("button", { name: "Count 2" })).toBe(button)
})

it("shares derived values and never displays a new subtotal with the previous tax", () => {
  function Basket() {
    const view = machine(counter)

    const { data: quantity, send } = view
    const subtotal = quantity * 10
    const tax = subtotal / 10
    const total = subtotal + tax
    const summary = { total }
    const add = () => send.increment()
    return (
      <>
        <button onClick={add}>Add</button>
        <output>{total}</output>
        <button disabled={total === 0}>Pay {summary.total}</button>
      </>
    )
  }
  show(() => <Basket />)
  const output = screen.getByRole("status")
  const changes = new MutationObserver(() => {})
  changes.observe(output, { characterData: true, subtree: true })
  click("Add")
  expect(output.textContent).toBe("11")
  expect(changes.takeRecords()).toHaveLength(1)
  changes.disconnect()
  click("Add")
  expect(screen.getByRole("button", { name: "Pay 22" })).toHaveProperty("disabled", false)
})

it("follows only the selected source and keeps stable derived identities when inputs compare equal", () => {
  const left = f.actor(counter)
  const right = f.actor(counter)
  stops.push(left.stop, right.stop)
  function Compare() {
    const a = actor(left)
    const b = actor(right)
    const selected = a.data % 2 ? b.data : a.data
    const group = Math.floor(selected / 2)
    const entry = { group }
    const alias = entry
    return (
      <>
        <button onClick={a.send.increment}>Left</button>
        <button onClick={b.send.increment}>Right</button>
        <output>
          {selected} / {alias.group}
        </output>
      </>
    )
  }
  show(() => <Compare />)
  const status = () => screen.getByRole("status").textContent
  click("Right")
  expect(status()).toBe("0 / 0")
  click("Left")
  expect(status()).toBe("1 / 0")
  click("Right")
  expect(status()).toBe("2 / 1")
  click("Left")
  click("Right")
  expect(status()).toBe("2 / 1")
  click("Left")
  expect(status()).toBe("3 / 1")
})

it("retains a child's actor, DOM and focus while renewing callbacks through a second component", () => {
  type Props = { count: number; add: () => void }
  let captured: (() => void) | undefined
  function Child({ count: parent, add }: Props) {
    const local = machine(counter)
    const sum = local.data + parent
    return (
      <>
        <button onClick={local.send.increment}>Child {local.data}</button>
        <button
          onClick={() => {
            captured = add
            add()
          }}
        >
          Parent {parent}
        </button>
        <output>{sum}</output>
      </>
    )
  }
  const Pass = (props: Props) => <Child count={props.count} add={props.add} />
  function Parent() {
    const { data, send } = machine(counter)
    return <Pass count={data} add={send.increment} />
  }
  show(() => <Parent />)
  click("Child 0")
  const button = screen.getByRole("button", { name: "Parent 0" })
  button.focus()
  fireEvent.click(button)
  captured!()
  expect(screen.getByRole("button", { name: "Parent 1" })).toBe(button)
  expect(document.activeElement).toBe(button)
  fireEvent.click(button)
  expect(screen.getByRole("status").textContent).toBe("3")
  expect(screen.getByRole("button", { name: "Child 1" })).toBeDefined()
})

it("forwards a send without injecting a browser event, and preserves explicit payloads", () => {
  function Controls({ add, onSet }: { add: () => void; onSet: (value: number) => void }) {
    return (
      <>
        <button onClick={add}>Add</button>
        <button onClick={() => onSet(42)}>Set</button>
      </>
    )
  }
  const model = f.machine(
    { state: "active", data: 0 },
    {
      active: f.on(f.data<number>, {
        add: f.to("active", (n, payload: void) => (payload === undefined ? n + 1 : -1)),
        set: f.to("active", (_, value: number) => value),
      }),
    },
  )
  function ControlsPage() {
    const view = machine(model)

    const add = view.send.add
    return (
      <>
        <Controls add={add} onSet={view.send.set} />
        <output>{view.data}</output>
      </>
    )
  }
  show(() => <ControlsPage />)
  click("Add")
  expect(screen.getByRole("status").textContent).toBe("1")
  click("Set")
  expect(screen.getByRole("status").textContent).toBe("42")
})

it("keeps reactive text and nested JSX live when passed as children", () => {
  const Frame = ({ children }: { children: Node | string | number }) => (
    <section>{children}</section>
  )
  function Panel() {
    const { data, send } = machine(counter)
    return (
      <Frame>
        <button onClick={send.increment}>
          <Frame>{data}</Frame>
        </button>
      </Frame>
    )
  }
  show(() => <Panel />)
  const button = screen.getByRole("button", { name: "0" })
  fireEvent.click(button)
  expect(screen.getByRole("button", { name: "1" })).toBe(button)
})

it("reuses one calculated object across siblings until a selected value changes", () => {
  type Group = { number: number }
  const bookmark = f.machine("empty", {
    empty: { pin: "pinned" },
    pinned: f.on(f.data<Group>, { clear: "empty" }),
  })
  function Pin({ group }: { group: Group }) {
    const view = machine(bookmark)
    const pinned = view.state === "pinned" && view.data === group
    return (
      <>
        <button onClick={() => view.send.pin?.(group)}>Pin</button>
        <span>{pinned ? "Pinned" : "Unpinned"}</span>
      </>
    )
  }
  function App() {
    const { data, send } = machine(counter)

    const number = Math.floor(data / 2)
    const group = { number }
    return (
      <>
        <button onClick={send.increment}>Next</button>
        <output>{group.number}</output>
        <Pin group={group} />
      </>
    )
  }
  show(() => <App />)
  click("Pin")
  expect(screen.getByText("Pinned")).toBeDefined()
  click("Next")
  expect(screen.getByText("Pinned")).toBeDefined()
  click("Next")
  expect(screen.getByText("Unpinned")).toBeDefined()
  expect(screen.getByRole("status").textContent).toBe("1")
})

it("switches borrowed actors without resetting local work or retargeting a captured send", () => {
  const first = f.actor(counter)
  const second = f.actor(counter)
  stops.push(first.stop, second.stop)
  let captured: typeof first.view.send.increment | undefined
  function Card(props: { session: typeof first; label: string }) {
    const { session: borrowed } = props
    const view = actor(borrowed)
    const local = machine(counter)
    return (
      <>
        <button onClick={view.send.increment}>
          {props.label} {view.data}
        </button>
        <button
          onClick={() => {
            captured = view.send.increment
            local.send.increment()
          }}
        >
          Capture {local.data}
        </button>
      </>
    )
  }
  function Parent() {
    const { data, send } = machine(counter)

    const session = data % 2 ? second : first
    return (
      <>
        <button onClick={send.increment}>Change</button>
        <Card session={session} label={data % 2 ? "Second" : "First"} />
      </>
    )
  }
  const close = show(() => <Parent />)
  click("First 0")
  click("Capture 0")
  const button = screen.getByRole("button", { name: "First 1" })
  button.focus()
  click("Change")
  expect(screen.getByRole("button", { name: "Second 0" })).toBe(button)
  expect(document.activeElement).toBe(button)
  expect(screen.getByRole("button", { name: "Capture 1" })).toBeDefined()
  expect(captured!().status).toBe("accepted")
  expect(captured!().status).toBe("stale")
  expect(button.textContent).toBe("Second 0")
  fireEvent.click(button)
  expect(second.view.data).toBe(1)
  click("Change")
  expect(button.textContent).toBe("First 2")
  close()
  fireEvent.click(button)
  expect(first.view.data).toBe(2)
  expect(first.view.send.increment().status).toBe("accepted")
  expect(second.view.send.increment().status).toBe("accepted")
  expect(button.textContent).toBe("First 2")
})

it("keeps owned machine setup fixed when its inputs change", () => {
  function Child({ initial }: { initial: number }) {
    const view = machine(counter, { initial: { state: "active", data: initial } })
    return <output>{view.data}</output>
  }
  function Invalid() {
    const { data } = machine(counter)
    return <Child initial={data} />
  }
  expect(() => show(() => <Invalid />)).toThrow(/stable inputs.*in setup of Child/)
  expect(screen.queryByRole("status")).toBeNull()
})

it("switches stores even with equal snapshots and ignores queued notifications after release", () => {
  function field(name: string) {
    const input = document.createElement("input")
    input.setAttribute("aria-label", name)
    const queued: (() => void)[] = []
    let closed = false
    const store = {
      get: () => {
        if (closed) throw new Error("Cannot read a closed field")
        return input.value
      },
      subscribe(notify: () => void) {
        queued.push(notify)
        input.addEventListener("input", notify)
        return () => {
          closed = true
          input.removeEventListener("input", notify)
        }
      },
    }
    return { input, queued, store }
  }
  const first = field("First")
  const second = field("Second")
  function Page() {
    const { data, send } = machine(counter)

    const name = source(data < 2 ? first.store : second.store)
    return (
      <>
        {first.input}
        {second.input}
        <button onClick={send.increment}>Choose</button>
        <output>{name}</output>
      </>
    )
  }
  const close = show(() => <Page />)
  const output = screen.getByRole("status")
  click("Choose")
  expect(first.queued).toHaveLength(1)
  click("Choose")
  fireEvent.input(screen.getByRole("textbox", { name: "Second" }), { target: { value: "New" } })
  expect(output.textContent).toBe("New")
  fireEvent.input(screen.getByRole("textbox", { name: "First" }), { target: { value: "Old" } })
  first.queued[0]!()
  expect(output.textContent).toBe("New")
  close()
  second.input.value = "Late"
  second.queued[0]!()
  expect(output.textContent).toBe("New")
})

it("updates a derived list and disposes child bindings when a row leaves", () => {
  const Items = ({ items }: { items: readonly string[] }) => (
    <ul>
      {items.map((item) => (
        <li key={item}>
          <Product name={item} />
        </li>
      ))}
    </ul>
  )
  function Product({ name }: { name: string }) {
    const local = machine(counter)
    const label = name.toUpperCase()
    return (
      <button onClick={local.send.increment}>
        {label} {local.data}
      </button>
    )
  }
  function Page() {
    const { data, send } = machine(counter)

    const items = data === 0 ? ["a", "b"] : ["b"]
    return (
      <>
        <button onClick={send.increment}>Filter</button>
        <Items items={items} />
      </>
    )
  }
  show(() => <Page />)
  const removed = screen.getByRole("button", { name: "A 0" })
  click("B 0")
  const retained = screen.getByRole("button", { name: "B 1" })
  click("Filter")
  expect(screen.getByRole("button", { name: "B 1" })).toBe(retained)
  expect(screen.queryByRole("button", { name: "A 0" })).toBeNull()
  fireEvent.click(removed)
  expect(removed.textContent).toBe("A 0")
})

it("keeps a send's payload contract inside a derived object", () => {
  function Toolbar({ actions }: { actions: { add: () => void } }) {
    return <button onClick={actions.add}>Add</button>
  }
  function Basket() {
    const view = machine(counter)

    const actions = { add: view.send.increment }
    return (
      <>
        <Toolbar actions={actions} />
        <output>{view.data}</output>
      </>
    )
  }
  show(() => <Basket />)
  click("Add")
  expect(screen.getByRole("status").textContent).toBe("1")
})

it("passes a stable element ref through a child component", () => {
  function Field({ focus }: { focus: (node: HTMLInputElement) => void }) {
    return <input aria-label="Amount" ref={focus} />
  }
  let field: HTMLInputElement | undefined
  show(() => (
    <Field
      focus={(node) => {
        field = node
      }}
    />
  ))
  expect(field).toBe(screen.getByRole("textbox", { name: "Amount" }))
})

it("keeps an in-flight child callback on its own visit across await", async () => {
  const wait = Promise.withResolvers<void>()
  function Deferred({ add }: { add: () => void }) {
    const later = async () => {
      await wait.promise
      add()
    }
    return <button onClick={later}>Add later</button>
  }
  function Parent() {
    const { data, send } = machine(counter)
    return (
      <>
        <Deferred add={send.increment} />
        <button onClick={send.increment}>Add now</button>
        <output>{data}</output>
      </>
    )
  }
  show(() => <Parent />)
  click("Add later")
  click("Add now")
  wait.resolve()
  await wait.promise
  expect(screen.getByRole("status").textContent).toBe("1")
  click("Add later")
  expect(await screen.findByText("2")).toBe(screen.getByRole("status"))
})

it("keeps local work on the same key and releases a whole nested subtree exactly once on replacement", () => {
  const events: string[] = []
  const shared = f.actor(counter)
  stops.push(shared.stop)
  function Leaf() {
    const view = actor(shared)
    onDispose(() => events.push("leaf"))
    return <button onClick={view.send.increment}>Shared {view.data}</button>
  }
  function Card({ label, children }: { label: number; children: Node }) {
    const local = machine(counter)
    onDispose(() => events.push("card"))
    return (
      <>
        <button onClick={local.send.increment}>Local {local.data}</button>
        <output>{label}</output>
        {children}
      </>
    )
  }
  function Parent() {
    const { data, send } = machine(counter)

    const id = Math.floor(data / 2)
    return (
      <>
        <button onClick={send.increment}>Next</button>
        <Card key={id} label={data}>
          <Leaf />
        </Card>
      </>
    )
  }
  const close = show(() => <Parent />)
  click("Shared 0")
  click("Local 0")
  const local = screen.getByRole("button", { name: "Local 1" })
  const old = screen.getByRole("button", { name: "Shared 1" })
  local.focus()
  click("Next")
  expect(document.activeElement).toBe(local)
  expect(screen.getByRole("status").textContent).toBe("1")
  expect(events).toEqual([])
  click("Next")
  expect(screen.getByRole("button", { name: "Local 0" })).not.toBe(local)
  expect(events.sort()).toEqual(["card", "leaf"])
  fireEvent.click(old)
  click("Shared 1")
  expect(shared.view.data).toBe(2)
  expect(old.textContent).toBe("Shared 1")
  close()
  close()
  expect(events.sort()).toEqual(["card", "card", "leaf", "leaf"])
  expect(shared.view.send.increment().status).toBe("accepted")
})

it("moves component ranges with conditional siblings and forgets state only for removed keys", () => {
  const removed: string[] = []
  function Row({ name, id }: { name: string; id: string }) {
    const count = machine(counter)
    onDispose(() => removed.push(id))
    return (
      <>
        <button onClick={count.send.increment}>
          {name} {count.data}
        </button>
        {count.data > 0 && <output>{name} selected</output>}
      </>
    )
  }
  function List() {
    const { data, send } = machine(counter)

    const a = { id: "a", name: data === 0 ? "Alpha" : "Apple" }
    const b = { id: "b", name: "Beta" }
    const rows = data === 0 ? [a, b] : data === 2 ? [b] : [b, a]
    return (
      <>
        <button onClick={send.increment}>Change</button>
        <section aria-label="Rows">
          {rows.map((row) => (
            <Row key={row.id} id={row.id} name={row.name} />
          ))}
        </section>
      </>
    )
  }
  const close = show(() => <List />)
  click("Alpha 0")
  const original = screen.getByRole("button", { name: "Alpha 1" })
  const selected = screen.getByRole("status")
  const list = screen.getByRole("region", { name: "Rows" })
  original.focus()
  click("Change")
  expect(document.activeElement).toBe(original)
  expect(list.textContent).toBe("Beta 0Apple 1Apple selected")
  expect(screen.getByRole("button", { name: "Apple 1" })).toBe(original)
  expect(screen.getByRole("status")).toBe(selected)
  expect(removed).toEqual([])
  click("Change")
  expect(removed).toEqual(["a"])
  expect(list.textContent).toBe("Beta 0")
  fireEvent.click(original)
  expect(original.textContent).toBe("Apple 1")
  click("Change")
  expect(screen.getByRole("button", { name: "Apple 0" })).not.toBe(original)
  close()
  expect(removed.sort()).toEqual(["a", "a", "b"])
})

it("moves keyed fragments as a unit without adding wrapper elements", () => {
  function Entries() {
    const { data, send } = machine(counter)

    const order = data ? ["b", "a"] : ["a", "b"]
    return (
      <>
        <button onClick={send.increment}>Reverse</button>
        <dl aria-label="Terms">
          {order.map((term) => (
            <Fragment key={term}>
              <dt>{term}</dt>
              <dd>{term.toUpperCase()}</dd>
            </Fragment>
          ))}
        </dl>
      </>
    )
  }
  show(() => <Entries />)
  const term = screen.getByText("a")
  const definition = screen.getByText("A")
  click("Reverse")
  expect(screen.getByText("a")).toBe(term)
  expect(screen.getByText("A")).toBe(definition)
  expect(term.parentElement?.textContent).toBe("bBaA")
  expect(term.nextElementSibling).toBe(definition)
})

it("releases earlier children when a later keyed child fails during setup", () => {
  const events: string[] = []
  function Child({ id }: { id: string }) {
    onDispose(() => events.push(id))
    return <button>{id}</button>
  }
  function Broken(): never {
    onDispose(() => events.push("broken"))
    throw new Error("Cannot open child")
  }
  expect(() =>
    show(() => (
      <>
        <Child key="first" id="first" />
        <Broken key="broken" />
      </>
    )),
  ).toThrow("Cannot open child")
  expect(events).toEqual(["broken", "first"])
  expect(screen.queryByRole("button")).toBeNull()
})

it("finishes disposing siblings and removes the mount even when one cleanup fails", () => {
  const events: string[] = []
  function Child({ name }: { name: string }) {
    onDispose(() => events.push(name))
    onDispose(() => {
      if (name === "last") throw new Error("Cleanup failed")
    })
    return <button>{name}</button>
  }
  const close = show(() => (
    <>
      <Child name="first" />
      <Child name="last" />
    </>
  ))
  expect(close).toThrow(AggregateError)
  close()
  expect(events).toEqual(["last", "first"])
  expect(screen.queryByRole("button")).toBeNull()
})

it("rejects duplicate keys before starting any row", () => {
  const started: string[] = []
  function Row() {
    started.push("row")
    return <button>Choose</button>
  }
  const rows = ["a", "a"]
  expect(() =>
    show(() => (
      <section>
        {rows.map((id) => (
          <Row key={id} />
        ))}
      </section>
    )),
  ).toThrow("Duplicate row key: a")
  expect(started).toEqual([])
})

it("runs only consumers of the changed selection and renews direct actions", () => {
  const reads: string[] = []
  function label(name: string, value: number) {
    reads.push(name)
    return name + " " + value
  }
  function Page() {
    const { data, send } = machine(counter)

    const page = Math.floor(data / 2)
    const parity = data % 2
    return (
      <>
        <button onClick={send.increment}>Next</button>
        <output>{label("Page", page)}</output>
        <p>{label("Parity", parity)}</p>
      </>
    )
  }
  show(() => <Page />)
  const output = screen.getByRole("status")
  expect(output.textContent).toBe("Page 0")
  reads.length = 0
  click("Next")
  expect(screen.getByText("Parity 1")).toBeDefined()
  expect(reads).toEqual(["Parity"])
  reads.length = 0
  click("Next")
  expect(output.textContent).toBe("Page 1")
  expect(screen.getByText("Parity 0")).toBeDefined()
  expect(reads).toEqual(["Page", "Parity"])
})

it("skips unchanged declarations and props even when other fields change", () => {
  const calls: string[] = []
  function format(name: string, value: number) {
    calls.push(name)
    return name + " " + value
  }
  function Child({ page }: { page: number }) {
    return <p>{format("Child", page)}</p>
  }
  function Parent() {
    const view = machine(counter)

    const page = Math.floor(view.data / 2)
    return (
      <>
        <button onClick={view.send.increment}>Next</button>
        <output>{format("Page", page)}</output>
        <Child page={Math.floor(view.data / 2)} />
      </>
    )
  }
  show(() => <Parent />)
  calls.length = 0
  click("Next")
  expect(calls).toEqual([])
  click("Next")
  expect(screen.getByText("Page 1")).toBeDefined()
  expect(screen.getByText("Child 1")).toBeDefined()
  expect(calls).toEqual(["Page", "Child"])
})

it("keeps a filtered list when only its selection changes", () => {
  type Notes = { titles: readonly string[]; active: string }
  const notes = f.machine(
    { state: "open", data: { titles: ["Brook", "Orchard"], active: "Brook" } },
    {
      open: f.on(f.data<Notes>, {
        pick: f.stay((data, active: string) => ({ ...data, active })),
        add: f.stay((data) => ({ ...data, titles: [...data.titles, "Steps"] })),
      }),
    },
  )
  const visited: string[] = []
  function visible(title: string) {
    visited.push(title)
    return title.length > 0
  }
  function Page() {
    const view = machine(notes)
    const titles = view.data.titles.filter(visible)
    return (
      <>
        {titles.map((title) => (
          <button
            key={title}
            aria-pressed={view.data.active === title}
            onClick={() => view.send.pick(title)}
          >
            {title}
          </button>
        ))}
        <button onClick={view.send.add}>Add</button>
      </>
    )
  }
  show(() => <Page />)
  const orchard = screen.getByRole("button", { name: "Orchard", pressed: false })
  visited.length = 0
  fireEvent.click(orchard)
  expect(screen.getByRole("button", { name: "Orchard", pressed: true })).toBe(orchard)
  expect(visited).toEqual([])
  click("Add")
  expect(screen.getByRole("button", { name: "Steps" })).toBeDefined()
  expect(visited).toEqual(["Brook", "Orchard", "Steps"])
})
