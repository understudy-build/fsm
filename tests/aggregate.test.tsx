// @vitest-environment happy-dom
/** @jsxImportSource @understudy-build/fsm/dom */
import { fireEvent, screen } from "@testing-library/dom"
import * as f from "@understudy-build/fsm"
import { actor, batch, deferred, machine, mount } from "@understudy-build/fsm/dom"
import { afterEach, expect, it, vi } from "vitest"

import { lower } from "../src/compiler/lower.js"

const stops: (() => void)[] = []
function store<T>(initial: T) {
  const values = f.machine(
    { state: "active", data: initial },
    {
      active: f.on(f.data<T>, { replace: f.stay((_, next: T) => next) }),
    },
  )
  const session = f.actor(values)
  stops.push(session.stop)
  return session
}
afterEach(() => {
  for (const stop of stops.splice(0).reverse()) stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it("prices only the edited coffee and recomputes delivery across the threshold", () => {
  const priced: string[] = []
  const formatted: string[] = []
  function coffee(name: string, cents: number) {
    return {
      name,
      get cents() {
        priced.push(name)
        return cents
      },
    }
  }
  const blends = [coffee("House", 5000), coffee("Alto", 2500), coffee("Rift", 1250)]
  type Blend = (typeof blends)[number]
  const order = f.machine(
    { state: "editing", data: new Map(blends.map((p) => [p, 1])) },
    {
      editing: f.on(f.data<ReadonlyMap<Blend, number>>, {
        add: f.stay((before, blend: Blend) =>
          new Map(before).set(blend, (before.get(blend) ?? 0) + 1),
        ),
      }),
    },
  )
  function format(blend: Blend, quantity: number) {
    formatted.push(blend.name)
    return blend.name + " × " + quantity
  }
  function Order() {
    const view = machine(order)
    const quantities = view.data
    const subtotal = blends.reduce(
      (sum, blend) => sum + blend.cents * (quantities.get(blend) ?? 0),
      0,
    )
    const count = blends.filter((blend) => (quantities.get(blend) ?? 0) > 1).length
    const delivery = subtotal >= 12500 ? 0 : 800
    return (
      <>
        {blends.map((blend) => (
          <button key={blend.name} onClick={() => view.send.add(blend)}>
            {format(blend, quantities.get(blend) ?? 0)}
          </button>
        ))}
        <output>
          {subtotal} + {delivery} = {subtotal + delivery}, {count} in bulk
        </output>
      </>
    )
  }
  stops.push(mount(document.body, () => <Order />))
  const total = screen.getByRole("status")
  const house = screen.getByRole("button", { name: "House × 1" })
  expect(total.textContent).toBe("8750 + 800 = 9550, 0 in bulk")
  priced.length = formatted.length = 0
  fireEvent.click(house)
  expect(screen.getByRole("button", { name: "House × 2" })).toBe(house)
  expect(total.textContent).toBe("13750 + 0 = 13750, 1 in bulk")
  expect(priced).toEqual(["House"])
  expect(formatted).toEqual(["House"])
})

it("agrees with a fresh left fold for duplicate keys, bulk edits, reorders and inexact arithmetic", () => {
  const keys = store([0, 1, 1, 2])
  const values = store([3, 5, 7])
  function Totals() {
    const { data: items } = actor(keys)
    const { data: table } = actor(values)
    const sum = items.reduce((total, id) => total + table[id]!, 0)
    return <output>{sum}</output>
  }
  stops.push(mount(document.body, () => <Totals />))
  const output = screen.getByRole("status")
  function compare() {
    const expected = keys.view.data.reduce((acc, id) => acc + values.view.data[id]!, 0)
    expect(output.textContent).toBe(String(expected))
  }
  compare()
  values.view.send.replace([3, 10, 7])
  compare()
  batch(() => {
    keys.view.send.replace([2, 0, 1])
    values.view.send.replace([1, 3, 5])
  })
  compare()
  for (const first of [2, Number.MAX_SAFE_INTEGER, 4, 0.2, 0.1, NaN, Infinity, -9, 10, 5]) {
    values.view.send.replace([first, 3, 5])
    compare()
  }
  values.view.send.replace([0.1, 0.2, 0.3])
  compare()
  keys.view.send.replace([0, 1, 2])
  compare()
  keys.view.send.replace([])
  compare()
  keys.view.send.replace(Object.defineProperty([0], "reduce", { value: () => 77 }))
  expect(output.textContent).toBe("77")
})

it("keeps custom get and has methods behind each row's own guard", () => {
  type Stock = Pick<ReadonlyMap<number, number>, "get" | "has">
  const stock = store<Stock>(
    new Map([
      [0, 3],
      [1, 4],
    ]),
  )
  const ids = [0, 1]
  function List() {
    const { data: table } = actor(stock)
    return (
      <ul>
        {ids.map((id) => (
          <li key={id}>{table.has(id) ? table.get(id) : "Hidden"}</li>
        ))}
      </ul>
    )
  }
  stops.push(mount(document.body, () => <List />))
  const labels = () => screen.getAllByRole("listitem").map((node) => node.textContent)
  expect(labels()).toEqual(["3", "4"])
  const reads: number[] = []
  function custom(selected: number): Stock {
    return {
      has(id) {
        return id === selected
      },
      get(id) {
        reads.push(id)
        return selected + 10
      },
    }
  }
  stock.view.send.replace(custom(1))
  expect(labels()).toEqual(["Hidden", "11"])
  expect(reads).toEqual([1])
  stock.view.send.replace(custom(0))
  expect(labels()).toEqual(["10", "Hidden"])
  expect(reads).toEqual([1, 0])
  stock.view.send.replace(
    new Map([
      [0, 1],
      [1, 2],
    ]),
  )
  expect(labels()).toEqual(["1", "2"])
  stock.view.send.replace(new Map([[1, 9]]))
  expect(labels()).toEqual(["Hidden", "9"])
})

it("leaves a lookup dormant until the first item appears", () => {
  const keys = store<number[]>([])
  const reads: number[] = []
  const values = store({
    get prices() {
      reads.push(1)
      return [7]
    },
  })
  function Total() {
    const { data: items } = actor(keys)
    const { data: table } = actor(values)
    const sum = items.reduce((acc, id) => acc + table.prices[id]!, 0)
    return <output>{sum}</output>
  }
  stops.push(mount(document.body, () => <Total />))
  const output = screen.getByRole("status")
  expect(output.textContent).toBe("0")
  expect(reads).toHaveLength(0)
  keys.view.send.replace([0])
  expect(output.textContent).toBe("7")
})

it("keeps a failed or superseded preparation out of the committed total", () => {
  let elapsed = 0
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  vi.spyOn(performance, "now").mockImplementation(() => elapsed)
  const items = [
    {
      id: 0,
      get cents() {
        elapsed += 6
        return 5
      },
    },
    { id: 1, cents: 3 },
  ]
  const cart = store([1, 1])
  function display(total: number) {
    if (total === 13) throw new Error("Cannot display")
    return total
  }
  function View() {
    const quantities = actor(cart)
    const counts = deferred(quantities.data)
    const subtotal = items.reduce((sum, row) => sum + row.cents * counts[row.id]!, 0)
    return <output>{display(subtotal)}</output>
  }
  stops.push(mount(document.body, () => <View />))
  const output = screen.getByRole("status")
  cart.view.send.replace([2, 1])
  expect(() => vi.runAllTimers()).toThrow("Cannot display")
  expect(output.textContent).toBe("8")
  cart.view.send.replace([3, 1])
  vi.advanceTimersToNextTimer()
  expect(output.textContent).toBe("8")
  cart.view.send.replace([1, 2])
  vi.runAllTimers()
  expect(output.textContent).toBe("11")
})

it("preserves short circuits, other inputs, accumulator dependencies and unknown calls", () => {
  const expressions = [
    "items.reduce((sum, id) => sum + read(counts[id]), 0)",
    "items.reduce((sum, id) => sum + counts[id] * tax, 0)",
    "items.reduce((sum, id) => sum + counts[id] * sum, 0)",
    "items.reduce((sum, id) => sum + counts[other], 0)",
    "items.filter(id => id && counts[id]).length",
    "items.filter(row => counts.has(keyFor(row))).length",
    "items.filter(row => counts.has(row[field])).length",
  ]
  function compile(expression: string, optimize = true) {
    return lower(
      `import {source} from "@understudy-build/fsm/dom"
      function View(){ const counts = source(store)
      const total = ${expression}
      return <output>{total}</output> }`,
      { file: "aggregate.tsx", optimize },
    )
  }
  for (const expression of expressions)
    expect(compile(expression)).toEqual(compile(expression, false))
  const count = "items.filter(id => counts.has(id)).length"
  expect(compile(count)).not.toEqual(compile(count, false))
})

it("reads one price key for a known edit and recovers when commits skip a snapshot", () => {
  const reads: number[] = []
  const rows = [1, 2, 3].map((n) => ({
    get id() {
      reads.push(n)
      return n
    },
  }))
  const cart = f.machine(
    { state: "open", data: new Map<number, number>() },
    {
      open: f.on(f.data<ReadonlyMap<number, number>>, {
        add: f.stay((before, id: number) => new Map(before).set(id, (before.get(id) ?? 0) + 1)),
        replace: f.stay((_, next: ReadonlyMap<number, number>) => next),
      }),
    },
  )
  const order = f.actor(cart)
  stops.push(order.stop)
  function Lines() {
    const { data: quantities } = actor(order)
    const total = rows.reduce((sum, row) => sum + (quantities.get(row.id) ?? 0), 0)
    return (
      <>
        <output>{total}</output>
        <ul>
          {rows.map((row) => (
            <li key={row.id}>{quantities.get(row.id) ?? 0}</li>
          ))}
        </ul>
      </>
    )
  }
  stops.push(mount(document.body, () => <Lines />))
  function amounts() {
    return screen.getAllByRole("listitem").map((row) => Number(row.textContent))
  }
  const bill = screen.getByRole("status")
  const { add, replace } = order.view.send
  reads.length = 0
  add(2)
  expect(new Set(reads)).toEqual(new Set([2]))
  expect(amounts()).toEqual([0, 1, 0])
  expect(bill.textContent).toBe("1")
  batch(() => {
    add(1)
    add(3)
  })
  expect(amounts()).toEqual([1, 1, 1])
  expect(bill.textContent).toBe("3")
  const special = new Map([[2, 5]])
  Object.defineProperty(special, Symbol.iterator, {
    value: function* () {
      yield [3, 4]
    },
  })
  replace(special)
  add(1)
  expect(amounts()).toEqual([1, 0, 4])
  expect(bill.textContent).toBe("5")
  add(9)
  expect(bill.textContent).toBe("5")
})

it("keeps all occurrences of a repeated membership key in the count", () => {
  const marked = f.machine(
    { state: "open", data: new Set<number>() },
    {
      open: f.on(f.data<ReadonlySet<number>>, {
        toggle: f.stay((before, id: number) => {
          const next = new Set(before)
          if (!next.delete(id)) next.add(id)
          return next
        }),
      }),
    },
  )
  const ids = [1, 2, 1]
  function List() {
    const { data: selection, send } = machine(marked)
    const count = ids.filter((id) => selection.has(id)).length
    return (
      <>
        <button onClick={() => send.toggle(1)}>Select</button>
        <output>{count}</output>
      </>
    )
  }
  stops.push(mount(document.body, () => <List />))
  const button = screen.getByRole("button")
  fireEvent.click(button)
  expect(screen.getByRole("status").textContent).toBe("2")
  fireEvent.click(button)
  expect(screen.getByRole("status").textContent).toBe("0")
})

it("indexes a shared key path once per mount while each total reads its own table and amount", () => {
  const keys: number[] = []
  const rows = [1, 2, 1].map((id, i) => ({
    product: {
      get id() {
        keys.push(id)
        return id
      },
    },
    supplier: { id: i + 1 },
    price: i + 1,
  }))
  const stock = store<ReadonlyMap<number, number>>(new Map([[1, 3]]))
  const featured = store<ReadonlySet<number>>(new Set([1]))
  function Order() {
    const { data: quantities } = actor(stock)
    const { data: selected } = actor(featured)
    const count = rows.filter((item) => selected.has(item.product.id)).length
    const sum = rows.reduce(
      (total, row) => total + row.price * (quantities.get(row.product.id) ?? 0),
      0,
    )
    const suppliers = rows.filter((item) => selected.has(item.supplier.id)).length
    return (
      <output>
        Products {count}, suppliers {suppliers}, {sum} cents
      </output>
    )
  }

  for (let i = 0; i < 2; i++) {
    keys.length = 0
    stops.push(mount(document.body, () => <Order />))
    expect(keys).toEqual([1, 2, 1])
  }
  const bills = () => screen.getAllByRole("status").map((output) => output.textContent)
  const both = (value: string) => expect(bills()).toEqual([value, value])
  both("Products 2, suppliers 1, 12 cents")
  stock.view.send.replace(
    new Map([
      [1, 4],
      [2, 1],
    ]),
  )
  both("Products 2, suppliers 1, 18 cents")
  featured.view.send.replace(new Set([2, 3]))
  both("Products 1, suppliers 2, 18 cents")
})

it("discards a replacement sequence's shared membership when its preparation fails", () => {
  const reads: number[] = []
  function row(id: number) {
    return {
      get id() {
        reads.push(id)
        return id
      },
    }
  }
  const rows = store([row(1)])
  const prices = store(
    new Map([
      [1, 5],
      [2, 3],
    ]),
  )
  function display(total: number) {
    if (total === 6) throw new Error("Cannot display")
    return total
  }
  function Order() {
    const { data: items } = actor(rows)
    const { data: price } = actor(prices)
    const count = items.filter((item) => price.has(item.id)).length
    const sum = items.reduce((total, row) => total + (price.get(row.id) ?? 0), 0)
    return (
      <output>
        Items {count}, {display(sum)} cents
      </output>
    )
  }

  stops.push(mount(document.body, () => <Order />))
  const bill = screen.getByRole("status")
  const replacement = [row(2), row(2)]
  reads.length = 0
  expect(() => batch(() => rows.view.send.replace(replacement))).toThrow("Cannot display")
  expect(bill.textContent).toBe("Items 1, 5 cents")
  expect(reads).toEqual([2, 2])
  reads.length = 0
  prices.view.send.replace(new Map([[2, 4]]))
  expect(bill.textContent).toBe("Items 2, 8 cents")
  expect(reads).toEqual([2, 2])
})

it("keeps key reads and callbacks in source order for custom receivers", () => {
  const calls: string[] = []
  const rows = [1, 2].map((id) => ({
    get id() {
      calls.push(`id ${id}`)
      return id
    },
  }))
  const custom = store({
    has(id: number) {
      calls.push(`has ${id}`)
      return id === 1
    },
    get(id: number) {
      calls.push(`get ${id}`)
      return 2 * id
    },
  })
  function Order() {
    const { data: table } = actor(custom)
    const count = rows.filter((item) => table.has(item.id)).length
    const sum = rows.reduce((total, row) => total + table.get(row.id), 0)
    return (
      <output>
        Items {count}, {sum} cents
      </output>
    )
  }
  stops.push(mount(document.body, () => <Order />))
  expect(screen.getByRole("status").textContent).toBe("Items 1, 6 cents")
  expect(calls).toEqual(["id 1", "has 1", "id 2", "has 2", "id 1", "get 1", "id 2", "get 2"])
})
