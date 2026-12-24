import { expect, expectTypeOf, test } from "vitest"

import { resource } from "../src/activities.js"
import * as compose from "../src/compose.js"
import * as f from "../src/index.js"
import { simulate, replay } from "../src/verify.js"
import { waitFor } from "../src/workflow.js"
import { at } from "./record.js"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.on(f.data<string>, {
    search: f.to("loading"),
    lookup: f.task({ key: (city) => city, done: "ready", fail: "idle" }),
  }),
  ready: f.on(f.data<number>, { search: "loading" }),
})

test("primitive actions and task replies carry the value itself", async () => {
  const pending = search.next.search("Paris")
  expect(at(pending)).toEqual({ state: "loading", data: "Paris" })
  expect(at(pending.next["lookup.done"](0))).toEqual({ state: "ready", data: 0 })
  const sim = simulate(search)
  sim.send("search", "Paris")
  expectTypeOf(sim.job("lookup").input).toEqualTypeOf<string>()
  sim.job("lookup").resolve(5)
  expect(sim.get()).toEqual({ state: "ready", data: 5 })
  expect(
    replay(
      search,
      sim.steps.map((s) => s.event),
    ).at(-1)?.step,
  ).toMatchObject({ ...sim.get() })
  const app = f.actor(search, { tasks: { lookup: async (city) => city.length } })
  app.view.send.search!("Paris")
  expect(await waitFor(app, "ready")).toEqual(sim.get())
  app.stop()
})
test("false, zero and null are payloads and object rows keep their named arguments", () => {
  const choice = f.machine("idle", {
    idle: { check: "flag", clear: "empty", count: "count" },
    flag: f.data<boolean>,
    empty: f.data<null>,
    count: f.data<{ value: number }>,
  })
  expect(choice.next.check(false).data).toBe(false)
  expect(choice.next.clear(null).data).toBeNull()
  expect(choice.next.count({ value: 0 }).data.value).toBe(0)
  expect(at(search.step("idle", { type: "search", data: "Paris" }))).toEqual({
    state: "loading",
    data: "Paris",
  })
  const big = f.machine("idle", { idle: { set: "held" }, held: f.data<bigint> })
  expect(at(big.next.set(42n))).toEqual({ state: "held", data: 42n })
})

test("a primitive child exit keeps its value through pure and live parent completion", () => {
  const vote = f.machine("open", {
    open: { choose: "chosen" },
    chosen: f.data<"yes" | "no">,
  })
  const model = f.machine("voting", {
    voting: { ballot: compose.child(vote, { done: { chosen: "result" } }) },
    result: f.data<string>,
  })
  const step = compose.position(model).advance("ballot", (child) => {
    if (!child.is("open")) throw Error("Expected an open ballot")
    return child.next.choose("yes")
  })
  expect(at(step)).toEqual({ state: "result", data: "yes" })
  const app = f.actor(model)
  app.children.ballot!.view.send.choose!("yes")
  expect(app.get()).toEqual(at(step))
  app.stop()
})

class Money {
  readonly #cents: number
  constructor(cents: number) {
    this.#cents = cents
  }
  plus(cents: number) {
    return new Money(this.#cents + cents)
  }
  label() {
    return (this.#cents / 100).toFixed(2)
  }
}

test("a running actor stores a list, a map and a class instance as they are", async () => {
  const till = f.machine(
    { state: "scanning", data: [] },
    {
      scanning: f.on(f.data<readonly string[]>, {
        scan: f.stay((items, item: string) => [...items, item]),
        price: f.to("pricing", (items) => new Map(items.map((item) => [item, 1] as const))),
      }),
      pricing: f.on(f.data<ReadonlyMap<string, number>>, {
        total: f.task({ key: (items) => items, done: "due", fail: "closed" }),
      }),
      due: f.on(f.data<Money>, { tip: f.stay((due, cents: number) => due.plus(cents)) }),
      closed: {},
    },
  )
  const app = f.actor(till, {
    tasks: { total: async (items) => new Money(items.size * 250) },
  })
  app.view.send.scan!("tea")
  app.view.send.scan!("cake")
  expect(app.get()).toEqual({ state: "scanning", data: ["tea", "cake"] })
  const total = await app.view.send.price!().tasks.total
  if (total.status !== "done") throw Error(total.status)
  const { view } = app
  if (!view.is("due")) throw Error(view.state)
  expectTypeOf(view.data).toEqualTypeOf<Money>()
  expect(view.data).toBe(total.value)
  const tipped = view.send.tip(50)
  if (tipped.status !== "accepted") throw Error(tipped.status)
  expect(tipped.data.label()).toBe("5.50")
  app.stop()
})

test("a service result is data, even when it looks like a step or is a refusal", async () => {
  const inbox = f.machine("idle", {
    idle: { read: "reading" },
    reading: { load: f.task({ done: "loaded", fail: "idle" }) },
    loaded: f.on(f.data<unknown>, { read: "reading" }),
  })
  const replies: unknown[] = [
    { status: "refused", reason: "busy", state: "idle" },
    f.refuse("busy"),
  ]
  for (const reply of replies) {
    const app = f.actor(inbox, { tasks: { load: async () => reply } })
    expect(await app.view.send.read!().tasks.load).toEqual({ status: "done", value: reply })
    expect(app.get().state).toBe("loaded")
    expect(app.get().data).toBe(reply)
    app.stop()
  }
})

test("a bare destination stores what it is sent, even f.skip", () => {
  const box = f.machine("empty", { empty: { put: "full" }, full: f.data<symbol> })
  expect(box.next.put(f.skip)).toMatchObject({ state: "full", data: f.skip })
})

test("input reads a getter of a class instance or a map", async () => {
  class Invoice {
    constructor(readonly cents: number) {}
    get total() {
      return this.cents / 100
    }
  }
  const inputs: unknown[] = []
  const pay = async (input: number) => void inputs.push(input)
  const invoice = f.machine(
    { state: "due", data: new Invoice(250) },
    {
      due: f.on(f.data<Invoice>, { pay: f.task({ input: "total", done: "paid", fail: "paid" }) }),
      paid: {},
    },
  )
  const cart = f.machine(
    { state: "due", data: new Map([["tea", 1]]) },
    {
      due: f.on(f.data<ReadonlyMap<string, number>>, {
        pay: f.task({ input: "size", done: "paid", fail: "paid" }),
      }),
      paid: {},
    },
  )
  await waitFor(f.actor(invoice, { tasks: { pay } }), "paid")
  await waitFor(f.actor(cart, { tasks: { pay } }), "paid")
  expect(inputs).toEqual([2.5, 1])
})

test("a getter that throws takes the fail route", async () => {
  class Cart {
    get total(): number {
      throw Error("no prices")
    }
  }
  const work = {
    input: "total",
    key: () => 0,
    done: f.stay(() => new Cart()),
    fail: "open",
  } as const
  const cart = f.machine("open", {
    open: { pay: f.to("paying", () => new Cart()), book: f.to("booking", () => new Cart()) },
    paying: f.on(f.data<Cart>, { charge: f.task(work) }),
    booking: f.on(f.data<Cart>, { hold: resource<void>()(work) }),
  })
  const done = async () => {}
  const app = f.actor(cart, { tasks: { charge: done, hold: done, "hold.release": done } })
  const failed = { status: "failed", error: Error("no prices") }
  expect(await app.view.send.pay!().tasks.charge).toEqual(failed)
  expect(await app.view.send.book!().tasks.hold).toEqual(failed)
  expect(app.get()).toEqual({ state: "open" })
  app.stop()
})

test("a mapper can put any object in a state that declares unknown or object", () => {
  const box = f.machine("empty", {
    empty: {
      put: f.to("full", () => ({ a: 1 })),
      date: f.to("full", () => new Date(0)),
      map: f.to("held", () => new Map([["a", 1]])),
    },
    full: f.data<unknown>,
    held: f.data<object>,
  })
  expect(box.next.put().data).toEqual({ a: 1 })
  expect(box.next.date().data).toEqual(new Date(0))
  expect(box.next.map().data).toEqual(new Map([["a", 1]]))
})
