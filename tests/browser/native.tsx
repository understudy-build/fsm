/** @jsxImportSource @understudy-build/fsm/dom */
import { QueryClient } from "@tanstack/query-core"
import { fireEvent, within } from "@testing-library/dom"
import * as f from "@understudy-build/fsm"
import {
  actor,
  batch,
  deferred,
  element,
  elements,
  machine,
  mount,
  source,
} from "@understudy-build/fsm/dom"
import { inspect } from "@understudy-build/fsm/dom/inspect"
import { expect, it, vi } from "vitest"

import { documents } from "../../examples/auto-save-dom.js"
import { layout } from "../../examples/panel.js"
import { results, type Hits } from "../../examples/rows.js"

it("names the component and the source of a ref capture only known at runtime", () => {
  const selection = { get: () => 1042, subscribe: () => () => {} }
  function Ticket({ pinned }: { pinned?: number }) {
    const current = source(selection)
    const id = pinned ?? current
    return (
      <p
        ref={(node) => {
          node.id = String(id)
        }}
      />
    )
  }
  const close = mount(document.body, () => <Ticket pinned={1041} />)
  close()
  expect(() => mount(document.body, () => <Ticket />)).toThrow(
    /setup of Ticket, which reads source\(selection\) at .*native\.tsx:\d+:\d+/,
  )
})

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

it("publishes only the current 30,000 results while video frames keep playing", async () => {
  const search = f.machine(
    { state: "open", data: "initial" },
    {
      open: f.on(f.data<string>, { edit: f.stay((_, value: string) => value) }),
    },
  )
  const player = f.machine(
    { state: "playing", data: 0 },
    { playing: f.on(f.data<number>, { present: f.stay((_, frame: number) => frame) }) },
  )
  const playback = f.actor(player)
  const rows = Array.from({ length: 30_000 }, (_, i) => i)
  const started = Promise.withResolvers<void>()
  function results(term: string) {
    if (term === "old") started.resolve()
    return rows.map((i) => term + i)
  }
  function Page() {
    const input = machine(search)
    const video = actor(playback)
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
        <video aria-label="Preview" muted playsInline />
        <output aria-label="Presented frames">{video.data}</output>
        <ul aria-label="Results" aria-busy={input.data !== term}>
          {matches.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      </>
    )
  }
  const close = mount(document.body, () => <Page />)
  // Keep the source local and deterministic. The browser still captures,
  // plays and presents the stream through its native video pipeline.
  const canvas = document.createElement("canvas")
  const context = canvas.getContext("2d")!
  const stream = canvas.captureStream(60)
  let animation = 0
  let frame = 0
  function draw() {
    context.fillStyle = frame++ % 2 ? "blue" : "gold"
    context.fillRect(0, 0, canvas.width, canvas.height)
    animation = requestAnimationFrame(draw)
  }
  const page = within(document.body)
  const video = page.getByLabelText<HTMLVideoElement>("Preview")
  const list = page.getByRole("list")
  const visible: string[] = []
  const changes = new MutationObserver(() =>
    visible.push(list.firstElementChild?.textContent ?? ""),
  )
  function presented() {
    return new Promise<number>((resolve) => {
      video.requestVideoFrameCallback((_, { presentedFrames }) => {
        playback.view.send.present(presentedFrames)
        resolve(presentedFrames)
      })
    })
  }
  try {
    const searchbox = page.getByRole<HTMLInputElement>("searchbox")
    const counter = page.getByRole("status", { name: "Presented frames" })
    const edit = (value: string) => fireEvent.input(searchbox, { target: { value } })
    expect(list.childElementCount).toBe(rows.length)
    expect(list.firstElementChild?.textContent).toBe("initial0")
    changes.observe(list, { childList: true })
    video.srcObject = stream
    draw()
    await video.play()
    const first = await presented()
    edit("old")
    await started.promise
    edit("new")
    const next = await presented()
    expect(next).toBeGreaterThan(first)
    expect(counter.textContent).toBe(String(next))
    expect(searchbox.value).toBe("new")
    expect(list.getAttribute("aria-busy")).toBe("true")
    expect(list.firstElementChild?.textContent).toBe("initial0")
    await vi.waitFor(() => expect(list.getAttribute("aria-busy")).toBe("false"), {
      timeout: 10_000,
    })
    expect(list.childElementCount).toBe(rows.length)
    expect(visible).toEqual(["new0"])
    expect(list.firstElementChild?.textContent).toBe("new0")
    expect(list.lastElementChild?.textContent).toBe("new29999")
    // Exercise teardown with live list markers in the layout tree.
    expect(list.getBoundingClientRect().height).toBeGreaterThan(0)
    close()
    expect(list.isConnected).toBe(false)
    expect(list.childElementCount).toBe(rows.length)
  } finally {
    changes.disconnect()
    cancelAnimationFrame(animation)
    video.srcObject = null
    for (const track of stream.getTracks()) track.stop()
    close()
    playback.stop()
  }
}, 30_000)

it("traces keyed text, labels and lookups to each row's own committed inputs", () => {
  type Item = { id: string; label: string | number }
  const inventory = f.machine(
    {
      state: "open",
      data: [
        { id: "tea", label: 7 },
        { id: "coffee", label: "Coffee" },
      ],
    },
    {
      open: f.on(f.data<readonly Item[]>, {
        replace: f.stay((_, items: readonly Item[]) => items),
      }),
    },
  )
  const orders = f.machine(
    { state: "open", data: new Map<string, number>() },
    {
      open: f.on(f.data<ReadonlyMap<string, number>>, {
        add: f.stay((before, id: string) => new Map(before).set(id, (before.get(id) ?? 0) + 1)),
      }),
    },
  )
  const catalog = f.actor(inventory)
  const basket = f.actor(orders)
  function Shop() {
    const products = actor(catalog)
    const counts = actor(basket)
    return (
      <>
        <ul aria-label="Keys">
          {products.data.map((item) => (
            <li key={item.id}>{item.id}</li>
          ))}
        </ul>
        <ul aria-label="Labels">
          {products.data.map((item) => (
            <li key={item.id} class="title">
              {item.label}
            </li>
          ))}
        </ul>
        <ul aria-label="Quantities">
          {products.data.map((item) => (
            <li key={item.id}>{counts.data.get(item.id) ?? 0}</li>
          ))}
        </ul>
      </>
    )
  }
  const close = mount(document.body, () => <Shop />)
  try {
    const rows = (name: string) =>
      within(within(document.body).getByRole("list", { name })).getAllByRole("listitem")
    const key = rows("Keys")[0]!
    const label = rows("Labels")[0]!
    const [tea, coffee] = rows("Quantities")
    expect(inspect(key)?.bindings[0]).toMatchObject({
      site: { expression: "item.id", component: "Shop" },
      value: "tea",
      write: "text",
      resources: [{ site: { expression: "actor(catalog)" } }],
    })
    expect(inspect(label)?.bindings[0]).toMatchObject({
      site: { expression: "item.label" },
      value: 7,
      write: "text",
    })
    basket.view.send.add("tea")
    expect(tea!.textContent).toBe("1")
    const update = inspect(tea!.firstChild!)!
    expect(update.bindings[0]).toMatchObject({
      site: { expression: "counts.data.get(item.id) ?? 0" },
      value: 1,
      write: "text",
    })
    expect(update.bindings[0]!.resources.map(({ site }) => site.expression).sort()).toEqual([
      "actor(basket)",
      "actor(catalog)",
    ])
    expect(update.commit.bindings.filter((entry) => entry.write)).toMatchObject([
      { value: 1, write: "text" },
    ])
    expect(inspect(coffee!)?.bindings[0]?.value).toBe(0)
    const items = [
      { id: "coffee", label: "Espresso" },
      { id: "tea", label: "7" },
    ]
    catalog.view.send.replace(items)
    expect(rows("Labels")[1]).toBe(label)
    expect(inspect(label)?.bindings[0]).toMatchObject({
      value: "7",
      changed: true,
      resources: [{ snapshot: { data: items } }],
    })
    expect(inspect(label)?.bindings[0]?.write).toBeUndefined()
    expect(inspect(label)?.commit.bindings).toContainEqual(
      expect.objectContaining({ value: "Espresso", write: "text" }),
    )
    expect(rows("Quantities")[1]).toBe(tea)
    const espresso = rows("Labels")[0]!
    const committed = inspect(espresso)
    const invalid = {
      id: "tea",
      get label(): string {
        throw new Error("Missing price")
      },
    }
    expect(() =>
      batch(() => catalog.view.send.replace([{ id: "coffee", label: "Mocha" }, invalid])),
    ).toThrow("Missing price")
    expect(espresso.textContent).toBe("Espresso")
    expect(inspect(espresso)).toEqual(committed)
  } finally {
    close()
    catalog.stop()
    basket.stop()
  }
})

it("explains committed updates through a child component and releases a borrowed actor", () => {
  const count = f.machine(
    { state: "open", data: 0 },
    {
      open: f.on(f.data<number>, {
        add: f.stay((n) => n + 1),
        restart: f.to("open", (n) => n + 1),
      }),
    },
  )
  function counters(session: f.ActorOf<typeof count>) {
    function Counter() {
      const current = actor(session)
      return <Status view={current} />
    }
    return { Counter }
  }
  function Status({ view }: { view: f.ViewOf<typeof count> }) {
    const total = view.data * 2
    return <output>{total}</output>
  }
  const first = f.actor(count)
  const second = f.actor(count)
  const work = counters(first)
  const home = counters(second)
  const close = mount(document.body, () => (
    <>
      <work.Counter />
      <home.Counter />
    </>
  ))
  try {
    const [left, right] = within(document.body).getAllByRole("status")
    const details = () => inspect(left!.firstChild!)!.bindings[0]!
    const resource = () => details().resources[0]!
    expect(details().site).toMatchObject({
      component: "Status",
      expression: "total",
      file: expect.stringMatching(/native.tsx$/),
    })
    expect(resource()).toMatchObject({
      owner: "external",
      kind: "actor",
      status: "active",
      factory: { expression: "counters(first)" },
      site: { component: "Counter", expression: "actor(session)" },
      snapshot: { state: "open", data: 0 },
    })
    expect(inspect(right!)!.bindings[0]!.resources[0]!.factory?.expression).toBe("counters(second)")
    const firstVisit = resource().snapshot!.visit
    first.view.send.add()
    expect(left!.textContent).toBe("2")
    expect(details()).toMatchObject({ changed: true, value: 2, write: "text" })
    expect(resource().snapshot).toMatchObject({ visit: firstVisit, data: 1 })
    first.view.send.restart()
    expect(left!.textContent).toBe("4")
    expect(resource().snapshot!.visit).not.toBe(firstVisit)
    expect(inspect(left!)!.commit.bindings).toContainEqual(
      expect.objectContaining({ write: "text", value: 4 }),
    )
    close()
    expect(resource().status).toBe("released")
    first.view.send.add()
    expect(first.get().data).toBe(3)
  } finally {
    close()
    first.stop()
    second.stop()
  }
})

it("shows which control bindings a state change ran, retaining the previous commit after failure", () => {
  const lamp = f.machine("off", { off: { start: "on" }, on: { stop: "off" } })
  const session = f.actor(lamp)
  let fail = false
  function label(state: string) {
    if (fail) throw new Error("Cannot format")
    return state
  }
  function Page() {
    const view = actor(session)
    return (
      <>
        <output>{view.state === "on" ? "Lit" : "Dark"}</output>
        <p hidden={view.state === "off"}>{label(view.state)}</p>
      </>
    )
  }
  const close = mount(document.body, () => <Page />)
  try {
    const output = within(document.body).getByRole("status")
    const initial = inspect(output)!
    expect(initial.commit.patches[0]?.reason).toBe("Initial mount")
    expect(initial.bindings[0]?.site.sources).toMatchObject([
      { path: ["state"], states: expect.arrayContaining(["off", "on"]), via: [] },
    ])
    fail = true
    expect(() => batch(() => session.view.send.start?.())).toThrow("Cannot format")
    expect(inspect(output)).toEqual(initial)
    expect(output.textContent).toBe("Dark")
    fail = false
    session.view.send.stop?.()
    session.view.send.start?.()
    expect(inspect(output)!.commit.patches[0]?.indices).toEqual([0, 1])
    expect(inspect(output)!.bindings[0]?.resources[0]?.snapshot?.state).toBe("on")
    expect(output.textContent).toBe("Lit")
  } finally {
    close()
    session.stop()
  }
})

it("distinguishes a stopped workflow from a released observer across factory modules", () => {
  const client = new QueryClient()
  client.setQueryData(["draft", "work", "notes"], "Budget")
  const store = { account: "work", read: async () => "Budget", write: async () => {} }
  function workspace(client: QueryClient) {
    const views = documents({ client, store })
    return views
  }
  const work = workspace(client)
  const close = mount(document.body, () => (
    <>
      <work.Editor id="notes" />
      <work.Preview id="notes" />
    </>
  ))
  try {
    const page = within(document.body)
    const preview = page.getByRole("status", { name: "Saved document" })
    const editor = page.getByRole("status", { name: "Save status" })
    const input = page.getByRole("textbox", { name: "Draft" })
    const status = () => inspect(editor)!.bindings[0]!.resources[0]
    const observed = () => inspect(preview.firstChild!)!.bindings[0]!.resources[0]
    expect(observed()).toMatchObject({
      kind: "query",
      site: { component: "SavedDocument" },
      owner: "external",
      factory: { expression: "workspace(client)" },
    })
    expect(status()).toMatchObject({
      kind: "machine",
      owner: "Draft",
      status: "active",
      factory: observed()!.factory,
    })
    fireEvent.input(input, { target: { value: "changed" } })
    expect(status()?.snapshot?.state).toBe("editing")
    const field = inspect(input)!.bindings.find((item) => item.property === "value")
    expect(field?.changed).toBe(true)
    expect(field?.write).toBeUndefined()
    close()
    expect(observed()!.status).toBe("released")
    expect(status()!.status).toBe("stopped")
    expect(client.getQueryData(["draft", "work", "notes"])).toBe("Budget")
  } finally {
    close()
    client.clear()
  }
})

it("explains a line edit and a full recalculation without claiming unchanged text was written", () => {
  const prices = f.machine(
    {
      state: "open",
      data: new Map([
        ["tea", 4],
        ["coffee", 1],
      ]),
    },
    {
      open: f.on(f.data<ReadonlyMap<string, number>>, {
        price: f.stay((_, next: ReadonlyMap<string, number>) => next),
      }),
    },
  )
  const basket = f.actor(prices)
  const items = ["tea", "coffee"]
  function Checkout() {
    const view = actor(basket)
    const subtotal = items.reduce((sum, id) => sum + (view.data.get(id) ?? 0), 0)
    return (
      <>
        <output>{subtotal}</output>
        <span>{subtotal === 5 ? 7 : "7"}</span>
      </>
    )
  }
  const close = mount(document.body, () => <Checkout />)
  try {
    const page = within(document.body)
    const bill = page.getByRole("status")
    basket.view.send.price(
      new Map([
        ["tea", 4],
        ["coffee", 3],
      ]),
    )
    expect(bill.textContent).toBe("7")
    expect(inspect(bill)?.commit.calculations[0]).toMatchObject({ kind: "line", index: 1 })
    const same = inspect(page.getByText("7", { selector: "span" }))!.bindings[0]!
    expect(same.changed).toBe(true)
    expect(same.write).toBeUndefined()
    basket.view.send.price(
      new Map([
        ["tea", 5],
        ["coffee", 4],
      ]),
    )
    expect(bill.textContent).toBe("9")
    expect(inspect(bill)?.commit.calculations[0]).toMatchObject({
      kind: "rebuild",
      reason: "Multiple inputs changed",
    })
  } finally {
    close()
    basket.stop()
  }
})

it("keeps every row handler through a one-key edit and renews them on re-entry", () => {
  const marked = f.machine(
    { state: "open", data: new Set<string>() },
    {
      open: f.on(f.data<ReadonlySet<string>>, {
        mark: f.stay((before, id: string) => new Set(before).add(id)),
        clear: f.to("open", () => new Set<string>()),
      }),
    },
  )
  const box = f.actor(marked)
  const ids = ["A", "B", "C"]
  function Notes() {
    const view = actor(box)
    return (
      <section>
        {ids.map((id) => (
          <button key={id} aria-pressed={view.data.has(id)} onClick={() => view.send.mark(id)}>
            {id}
          </button>
        ))}
      </section>
    )
  }
  const close = mount(document.body, () => <Notes />)
  try {
    const page = within(document.body)
    const field = page.getByRole("button", { name: "B" })
    const writes = () =>
      inspect(field)!
        .commit.bindings.map((binding) => binding.write)
        .filter(Boolean)
    fireEvent.click(field)
    expect(page.getByRole("button", { pressed: true })).toBe(field)
    expect(writes()).toEqual(["aria-pressed"])
    box.view.send.clear()
    expect(writes().filter((name) => name === "onClick")).toHaveLength(3)
    expect(page.queryByRole("button", { pressed: true })).toBeNull()
    fireEvent.click(field)
    expect(page.getByRole("button", { pressed: true })).toBe(field)
  } finally {
    close()
    box.stop()
  }
})

it("observes size and presses on one real element while the state wants them", async () => {
  const panel = element<HTMLElement>()
  const session = f.actor(layout, { resources: { panel } })
  let width = 300
  const listeners = new Set<() => void>()
  const size = {
    get: () => width,
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
  }
  function resize(next: number) {
    width = next
    for (const notify of listeners) notify()
  }
  function Panel() {
    const view = actor(session)
    const wide = source(size)
    return (
      <main>
        <output>
          {view.state === "open" ? `${view.data.width} / ${view.data.pressed}` : "closed"}
        </output>
        <section aria-label="Panel" ref={panel} style={`height: 10px; width: ${wide}px`} />
      </main>
    )
  }
  session.attempt("open")
  const close = mount(document.body, () => <Panel />)
  const page = within(document.body)
  await expect.poll(() => page.getByRole("status").textContent).toBe("300 / 0")
  fireEvent.pointerDown(page.getByRole("region", { name: "Panel" }))
  resize(200)
  await expect.poll(() => page.getByRole("status").textContent).toBe("200 / 1")
  session.attempt("close")
  fireEvent.pointerDown(page.getByRole("region", { name: "Panel" }))
  resize(300)
  await new Promise(requestAnimationFrame)
  expect(page.getByRole("status").textContent).toBe("closed")
  close()
  session.stop()
})

it("moves real focus to a row once the slow list shows the requested result", async () => {
  const rows = elements<HTMLButtonElement, Hits>()
  const session = f.actor(results, { resources: { row: rows } })
  const hits = (search: string): Hits =>
    Array.from({ length: 2_000 }, (_, i) => ({ id: String(i), title: search + i }))
  function List() {
    const view = actor(session)
    const shown = deferred(view.data.hits)
    return (
      <main>
        <output>
          {view.match({
            listed: ({ data }) => (data.missed === undefined ? "" : "Missing " + data.missed),
            revealing: () => "Looking",
          })}
        </output>
        <ul lend={rows.of(shown)}>
          {shown.map((hit) => (
            <li key={hit.id}>
              <button lend={rows.at(hit.id)}>{hit.title}</button>
            </li>
          ))}
        </ul>
      </main>
    )
  }
  const close = mount(document.body, () => <List />)
  try {
    session.attempt("arrive", hits("old "))
    session.attempt("reveal", "7")
    session.attempt("arrive", hits("new "))
    session.attempt("reveal", "1999")
    expect(document.activeElement).toBe(document.body)
    await expect.poll(() => document.activeElement?.textContent).toBe("new 1999")
    session.attempt("arrive", hits("later ").slice(0, 5))
    session.attempt("reveal", "1999")
    await expect
      .poll(() => within(document.body).getByRole("status").textContent)
      .toBe("Missing 1999")
  } finally {
    close()
    session.stop()
  }
})
