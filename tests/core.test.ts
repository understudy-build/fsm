import { emit, type OutputOf } from "../src/output.js"
import { expect, expectTypeOf, test } from "vitest"
import {
  actor,
  after,
  match,
  machine,
  refuse,
  skip,
  state,
  stay,
  to,
  type Cases,
  type EventOf,
  type StateOf,
  type ReasonOf,
} from "../src/index.js"
import { replay } from "../src/verify.js"

const light = machine({ initial: "off", states: { off: { turnOn: "on" }, on: { turnOff: "off" } } })

test("a plain table gives a legal next step without a switch or a cast", () => {
  const next = light.step(light.initial, "turnOn")
  expectTypeOf(next.state._tag).toEqualTypeOf<"on">()
  expect(light.step(next.state, "turnOff").state).toEqual(light.initial)
  expect(light.attempt(light.initial, "turnOff")).toEqual({ _tag: "ignored" })
  expect(light.can(light.initial, "turnOff")).toBe(false)
})

test("events named task and after retain their exact edges and visibility", () => {
  const flow = machine({
    initial: "closed",
    internal: ["after"],
    states: { closed: { task: "opened" }, opened: { after: "closed" } },
  })
  const next = flow.next.task()
  expectTypeOf(next.state._tag).toEqualTypeOf<"opened">()
  expect(next.next.after().state).toEqual(flow.initial)
  const app = actor(flow)
  expectTypeOf<EventOf<typeof app>["_tag"]>().toEqualTypeOf<"task">()
  app.at("closed")!.task()
  expect(app.at("opened")).not.toHaveProperty("after")
  expect(replay(flow, ["task", "after"]).at(-1)?.step).toMatchObject({ state: flow.initial })
})

test("ordered choices infer both the refusal reason and the emitted payload", () => {
  const selection = machine<{
    state: Cases<{ empty: void; chosen: { id: number } }>
    event: Cases<{ select: { id: number }; clear: void }>
  }>()({
    initial: "empty",
    states: {
      empty: {
        select: [
          to("chosen", (_, { id }) =>
            id < 0 ? refuse("negative") : id === 0 ? skip : emit({ id }, { _tag: "record", id }),
          ),
          "empty",
        ],
      },
      chosen: { clear: "empty" },
    },
  })
  expectTypeOf<ReasonOf<typeof selection>>().toEqualTypeOf<"negative">()
  expectTypeOf<OutputOf<typeof selection>>().toEqualTypeOf<{
    readonly _tag: "record"
    readonly id: number
  }>()
  expect(selection.next.select({ id: -1 })).toEqual({ _tag: "refused", reason: "negative" })
  expect(selection.next.select({ id: 0 })).toMatchObject({ state: selection.initial })
  expect(selection.next.select({ id: 3 })).toMatchObject({
    state: { _tag: "chosen", id: 3 },
    outputs: [{ _tag: "record", id: 3 }],
  })
})

type Search = Cases<{ idle: void; loading: { query: string }; ready: { count: number } }>
type Event = Cases<{
  search: { query: string }
  found: { count: number }
  cancel: void
  reset: { all?: boolean }
}>
const search = machine<{ state: Search; event: Event }>()({
  initial: "idle",
  internal: ["found"],
  states: {
    idle: { search: to("loading", (_, { query }) => (query.trim() ? { query } : refuse("empty"))) },
    loading: {
      cancel: "idle",
      found: [
        to("ready", ({ query }, { count }) =>
          count > 0 ? emit({ count }, { _tag: "record", query }) : skip,
        ),
        "idle",
      ],
    },
    ready: { reset: "idle" },
  },
})

test("an ordered choice exposes every edge and selects the first match", () => {
  const loading = search.step(search.initial, { _tag: "search", query: "river" })
  if (loading._tag !== "accepted") throw new Error(loading.reason)
  const found = search.step(loading.state, { _tag: "found", count: 2 })
  expectTypeOf(found.state).toEqualTypeOf<Extract<Search, { _tag: "ready" | "idle" }>>()
  expect(found).toEqual({
    _tag: "accepted",
    kind: "enter",
    state: { _tag: "ready", count: 2 },
    outputs: [{ _tag: "record", query: "river" }],
  })
  expect(search.step(loading.state, { _tag: "found", count: 0 }).state).toEqual(search.initial)
  expect(search.edges.filter((e) => e.event === "found").map((e) => e.to)).toEqual(["ready", "idle"])
  expectTypeOf<StateOf<typeof search>>().toEqualTypeOf<Search>()
  expectTypeOf<EventOf<typeof search>>().toEqualTypeOf<Event>()
  expectTypeOf<ReasonOf<typeof search>>().toEqualTypeOf<"empty">()
  expectTypeOf<OutputOf<typeof search>>().toEqualTypeOf<{
    readonly _tag: "record"
    readonly query: string
  }>()
})

test("the pure methods follow loops, branch independently and preserve the refusal type", () => {
  const { turnOn } = light.next
  const back = turnOn().next.turnOff().next.turnOn()
  expectTypeOf(back.state._tag).toEqualTypeOf<"on">()
  expect(back.state).toEqual(turnOn().state)
  const request = search.next.search({ query: "river" })
  if (request._tag === "refused") throw new Error(request.reason)
  expect(request.next.found({ count: 1 }).outputs).toEqual([{ _tag: "record", query: "river" }])
  expect(request.next.cancel().state).toEqual(search.initial)
  const refusal = search.next.search({ query: "" })
  if (refusal._tag !== "refused") throw new Error("empty search accepted")
  expectTypeOf(refusal.reason).toEqualTypeOf<"empty">()
  expect(refusal.reason).toBe("empty")
})

test("a same-state update and re-entry are distinct edges even with equal data", () => {
  const flow = machine<{
    state: Cases<{ saving: { text: string } }>
    event: Cases<{ save: { text: string } }>
  }>()({
    initial: { _tag: "saving", text: "A" },
    states: {
      saving: {
        save: [
          stay(({ text }, event) => (text === event.text ? { text } : skip)),
          to("saving", (_, { text }) => ({ text })),
        ],
      },
    },
  })
  const updated = flow.next.save({ text: "A" })
  expect(updated.kind).toBe("stay")
  expect(updated.next.save({ text: "B" }).kind).toBe("enter")
  expect(flow.edges.map((e) => e.kind)).toEqual(["stay", "enter"])
})

test("refusal is visible to the caller and never runs effects", () => {
  const event = { _tag: "search", query: "  " } as const
  expect(search.step(search.initial, event)).toEqual({ _tag: "refused", reason: "empty" })
  expect(search.can(search.initial, event)).toBe(false)
  expect(search.step({ _tag: "ready", count: 1 }, "reset").state).toEqual(search.initial)
})

test("a compiled table has no prototype events and does not drift with caller mutations", () => {
  const states = {
    constructor: { toString: "valueOf" },
    valueOf: { ["__proto__"]: "constructor" },
  } as const
  const m = machine({ initial: "constructor", states })
  Object.assign(states.constructor, { toString: "constructor" })
  expect(m.step(m.initial, "toString").state._tag).toBe("valueOf")
  expect(m.attempt(m.initial, "__proto__")).toEqual({ _tag: "ignored" })
  expect(m.attempt({ _tag: "valueOf" }, "__proto__")._tag).toBe("accepted")
})

test("bad untyped targets name the broken edge", () => {
  // @ts-expect-error a target must have its own row
  expect(() => machine({ initial: "idle", states: { idle: { go: "typo" } } })).toThrow(
    'Unknown target "typo" at idle.go',
  )
})

test("bare sources and exhaustive match preserve the result of each case", () => {
  const ready = search.step({ _tag: "loading", query: "X" }, { _tag: "found", count: 5 })
  const view = match(ready.state, { idle: () => false as const, ready: ({ count }) => count })
  expectTypeOf(view).toEqualTypeOf<false | number>()
  expect(view).toBe(5)
  expect(light.step("off", "turnOn").state).toEqual({ _tag: "on" })
})

test("untyped strict callers get both tags and the dynamic alternative", () => {
  // @ts-expect-error incorrect source supplied by a JavaScript caller
  expect(() => light.step("on", "turnOn")).toThrow('"on" cannot handle "turnOn". Use attempt')
})

test("the compiler rejects collisions with generated replies across rows, and invalid deadlines", () => {
  type State = Cases<{ waiting: void; done: void }>
  const collision = machine<{ state: State; event: Cases<{ "waiting.after": void }> }>()
  expect(() =>
    collision({
      initial: "waiting",
      // @ts-expect-error a public event cannot impersonate a private deadline
      states: { waiting: { waiting: after(1, "done") }, done: { "waiting.after": "waiting" } },
    }),
  ).toThrow(/conflicts/)
  expect(() =>
    machine<{ state: State; event: never }>()({
      initial: "waiting",
      states: { waiting: { waiting: after(-1, "done") }, done: {} },
    }),
  ).toThrow(RangeError)
})

test("compilation ignores inherited enumerable getters and own enumerable symbol getters", () => {
  const proto = Object.defineProperty({}, "inherited", {
    enumerable: true,
    get() {
      throw new Error("inherited getter invoked")
    },
  })
  const sym = Symbol("extra")
  const states = Object.create(proto) as Record<PropertyKey, Record<string, string>>
  states.idle = { go: "done" }
  states.done = {}
  Object.defineProperty(states, sym, {
    enumerable: true,
    get() {
      throw new Error("symbol getter invoked")
    },
  })
  const m = machine({ initial: "idle", states: states as { idle: { go: "done" }; done: {} } })
  expect(m.states).toEqual(["idle", "done"])
  expect(m.step("idle", "go").state).toEqual({ _tag: "done" })
})

test("non-string event tags cannot bypass private reply ownership via object-key coercion", () => {
  const timed = machine("waiting", {
    waiting: { timeout: after(100, "done") },
    done: {},
  })
  const app = actor(timed)
  const forged = JSON.parse('{"_tag":["timeout.after"]}') as never
  expect(app.can(forged)).toBe(false)
  expect(app.attempt(forged)).toEqual({ _tag: "ignored" })
  expect(app.get()).toEqual({ _tag: "waiting" })
  expect(timed.can("waiting", forged)).toBe(false)
  expect(timed.attempt("waiting", forged)).toEqual({ _tag: "ignored" })
})

test("large choice lists deduplicate edges linearly", () => {
  const count = 2000
  const states: Record<string, Record<string, unknown>> = {}
  const branches = []
  for (let i = 0; i < count; i++) {
    const name = `s${i}`
    states[name] = {}
    branches.push(to(name, () => skip))
  }
  branches.push("s0")
  states.start = { go: branches }
  const m = machine({ initial: "start", states } as never)
  expect(m.edges).toHaveLength(count)
})

test("malformed routes without to and sparse choice arrays fail at construction", () => {
  expect(() =>
    machine({
      initial: "a",
      states: { a: { go: { map: () => ({}) } }, b: {} },
    } as never),
  ).toThrow('Unknown target "undefined"')
  const sparse: unknown[] = []
  sparse[1] = "b"
  expect(() =>
    machine({
      initial: "a",
      states: { a: { go: sparse }, b: {} },
    } as never),
  ).toThrow("Missing mapper")
})

test("spread-copied refuse and emit decisions retain captured values", () => {
  const m = machine("a", {
    a: {
      deny: to(
        "b",
        () => ({ ...refuse("old"), reason: "new" }) as unknown as ReturnType<typeof refuse<"old">>,
      ),
      send: to(
        "b",
        () =>
          ({
            ...emit({ x: 1 }, { _tag: "ping" }),
            data: { x: 2 },
            outputs: [{ _tag: "pong" }],
          }) as unknown as ReturnType<typeof emit<{ x: number }, { _tag: "ping" }>>,
      ),
    },
    b: state<{ x: number }>()({}),
  })
  expect(m.attempt("a", "deny")).toEqual({ _tag: "refused", reason: "old" })
  expect(m.attempt("a", "send")).toEqual({
    _tag: "accepted",
    kind: "enter",
    state: { _tag: "b", x: 1 },
    outputs: [{ _tag: "ping" }],
  })
})

test("user metadata on a mapped transition cannot turn it into a declaration", () => {
  const close = { ...to("closed", () => ({})), expand: "details" }
  const door = machine("open", { open: { close }, closed: {} })
  expect(door.next.close().state).toEqual({ _tag: "closed" })
})
