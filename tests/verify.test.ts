import { expect, expectTypeOf, it } from "vitest"

import { machine, refuse, skip, stay, to } from "../src/index.js"
import { analyze, mermaid, replay, verify } from "../src/verify.js"
import { emit } from "../src/workflow.js"
import { at } from "./record.js"

const light = machine({
  initial: "off",
  states: { off: { turnOn: "on" }, on: { turnOff: "off" } },
})

it("tries every bare event from each reachable state, including ignored attempts", () => {
  expect(verify(light)).toEqual({
    status: "checked",
    states: 2,
    steps: 4,
    covered: [
      { kind: "enter", from: "off", event: "turnOn", to: "on", trace: [{ type: "turnOn" }] },
      {
        kind: "enter",
        from: "on",
        event: "turnOff",
        to: "off",
        trace: [{ type: "turnOn" }, { type: "turnOff" }],
      },
    ],
    uncovered: [],
  })
  expect(
    verify(light, {
      depth: 1,
      transitions: {
        handled: ({ step }) => step.status !== "ignored",
      },
    }),
  ).toMatchObject({
    status: "broken",
    kind: "transition",
    invariant: "handled",
    trace: [{ type: "turnOff" }],
    state: "off",
  })
})

it("inspects edges returning from the last frontier before pruning known states", () => {
  const report = verify(light, {
    depth: 1,
    transitions: {
      irreversible: ({ step }) => step.status !== "accepted" || step.state !== "off",
    },
  })
  expect(report).toMatchObject({
    status: "broken",
    kind: "transition",
    invariant: "irreversible",
    trace: [{ type: "turnOn" }, { type: "turnOff" }],
  })
})

type Wallet = { open: { readonly balance: number } }
type Spend = { spend: { readonly amount: number } }
type Receipt = { readonly type: "paid"; readonly amount: number }

const wallet = machine<{ state: Wallet; event: Spend; output: Receipt; reason: "insufficient" }>()({
  initial: { state: "open", data: { balance: 5 } },
  states: {
    open: {
      spend: to("open", ({ balance }, { amount }) =>
        amount > balance
          ? refuse("insufficient")
          : emit({ balance: balance - amount }, { type: "paid", amount }),
      ),
    },
  },
})
const spend = (amount: number) => ({ type: "spend" as const, data: { amount } })

it("finds the shortest sampled counterexample and can replay it through the real transitions", () => {
  const report = verify(wallet, {
    events: [spend(1), spend(3), spend(2)],
    invariants: { reserve: ({ data: { balance } }) => balance > 0 },
  })
  if (report.status !== "broken") throw new Error(report.status)
  expect(report).toMatchObject({
    kind: "state",
    invariant: "reserve",
    state: "open",
    data: { balance: 0 },
    trace: [spend(3), spend(2)],
  })
  expectTypeOf(report.trace[0]!.data.amount).toEqualTypeOf<number>()
  expect(replay(wallet, report.trace).at(-1)).toEqual({
    prev: { state: "open", data: { balance: 2 } },
    event: spend(2),
    step: {
      status: "accepted",
      kind: "enter",
      ...at(report),
      outputs: [{ type: "paid", amount: 2 }],
    },
  })
})

it("counts a guarded choice by destination, and keeps tags distinct with a custom key", () => {
  const door = machine<{
    state: { closed: void; denied: void; open: void }
    event: { push: { authorized: boolean }; reset: void }
  }>()({
    initial: "closed",
    states: {
      closed: {
        push: [to("open", (_, payload) => (payload.authorized ? undefined : skip)), "denied"],
      },
      denied: { reset: "closed" },
      open: {},
    },
  })
  const report = verify(door, {
    events: [{ type: "push", data: { authorized: false } }, "reset"],
    key: () => 0,
  })
  expect(report).toMatchObject({
    status: "checked",
    states: 2,
    uncovered: [{ from: "closed", event: "push", to: "open" }],
  })
  // @ts-expect-error The payloadless reset event cannot supply an authorized flag for push.
  verify(door)
})

it("checks initial invariants even with no events or step budget", () => {
  expect(
    verify(wallet, {
      events: [],
      maxSteps: 0,
      invariants: { empty: ({ data: { balance } }) => balance === 0 },
    }),
  ).toMatchObject({
    status: "broken",
    kind: "state",
    trace: [],
    invariant: "empty",
    steps: 0,
    states: 1,
  })
})

it("inspects refusal reasons and same-state outputs before deduplication", () => {
  const refused = verify(wallet, {
    events: [spend(6)],
    depth: 0,
    transitions: {
      affordable: ({ step }) => {
        if (step.status !== "refused") return true
        expectTypeOf(step.reason).toEqualTypeOf<"insufficient">()
        return false
      },
    },
  })
  expect(refused).toMatchObject({
    status: "broken",
    trace: [spend(6)],
    covered: [],
    uncovered: wallet.edges,
  })
  expect(verify(wallet, { events: [spend(0)], depth: 0 })).toMatchObject({
    status: "checked",
    states: 1,
  })
  const free = verify(wallet, {
    events: [spend(0)],
    depth: 0,
    transitions: {
      positive: ({ step }) =>
        step.status !== "accepted" || step.outputs.every((receipt) => receipt.amount > 0),
    },
  })
  expect(free).toMatchObject({
    status: "broken",
    trace: [spend(0)],
    covered: wallet.edges,
    uncovered: [],
  })
  expect(replay(wallet, [spend(6), spend(2)]).at(-1)?.step).toMatchObject({
    status: "accepted",
    data: { balance: 3 },
  })
})

it("distinguishes uncovered edges from missing samples and exhausted budgets", () => {
  expect(verify(wallet, { events: ({ data: { balance } }) => [spend(balance + 1)] })).toEqual({
    status: "checked",
    states: 1,
    steps: 1,
    covered: [],
    uncovered: wallet.edges,
  })
  expect(verify(wallet, { events: [] })).toMatchObject({
    status: "limited",
    reason: "events",
    steps: 0,
  })
  expect(verify(light, { events: ["turnOn"] })).toMatchObject({
    status: "limited",
    reason: "events",
    uncovered: [{ from: "on", event: "turnOff", to: "off" }],
  })
  expect(verify(light, { depth: 0 })).toMatchObject({
    status: "limited",
    reason: "depth",
    states: 1,
    steps: 2,
  })
  expect(verify(wallet, { events: [spend(-1)], maxStates: 2 })).toMatchObject({
    status: "limited",
    reason: "maxStates",
    states: 2,
  })
  expect(verify(wallet, { events: Array(100_000).fill(spend(0)), maxSteps: 3 })).toMatchObject({
    status: "limited",
    reason: "maxSteps",
    steps: 3,
  })
  expect(() => verify(light, { depth: -1 })).toThrow(RangeError)
  expect(() => verify(light, { maxStates: 0 })).toThrow(RangeError)
  expect(() => verify(light, { maxSteps: Infinity })).toThrow(RangeError)
})

it("preserves payload requirements in verification and replay", () => {
  expect(verify(wallet, { events: [spend(1)] })).toMatchObject({ status: "checked", states: 6 })
  // @ts-expect-error Required amounts cannot be synthesized from a tag.
  verify(wallet)
  // @ts-expect-error Payloaded machines require explicit samples.
  verify(wallet, { depth: 0 })
  // @ts-expect-error A bare spend event would bypass the amount requirement.
  verify(wallet, { events: ["spend"] })
  // @ts-expect-error A replay also needs the amount.
  expect(() => replay(wallet, ["spend"])).toThrow(TypeError)
  // @ts-expect-error Samples must belong to this model.
  verify(light, { events: ["blink"] })
})

type Cell = { cell: { readonly value: unknown } }
type Write = { write: { readonly value: unknown } }
const cell = machine<{ state: Cell; event: Write }>()({
  initial: { state: "cell", data: { value: null } },
  states: { cell: { write: to("cell", (_, { value }) => ({ value })) } },
})
const write = (value: unknown) => ({ type: "write" as const, data: { value } })

it("distinguishes rich values, sparse arrays, cycles and aliases without JSON collisions", () => {
  const loop: unknown[] = []
  loop.push(loop)
  const shared = {}
  const values = [
    undefined,
    NaN,
    Infinity,
    -Infinity,
    -0,
    0,
    1n,
    "1",
    new Date(0),
    new Date(0).toJSON(),
    {},
    { x: undefined },
    [],
    [undefined],
    Array(1),
    loop,
    [shared, shared],
    [{}, {}],
    new Set([1]),
    new Set([2]),
    new Map([[1, 2]]),
    new Map([[1, 3]]),
  ]
  expect(verify(cell, { events: values.map(write), depth: 1 })).toMatchObject({
    status: "checked",
    states: values.length + 1,
  })
})

it("orders nested collections before numbering aliases, including cycles back to the collection", () => {
  function graph(keys: string[], shared: boolean) {
    const map = new Map<string, unknown>()
    const values = new Set([map])
    for (const key of keys) map.set(key, shared ? values : new Set([map]))
    return map
  }
  const events = [
    graph(["A", "B"], true),
    graph(["B", "A"], true),
    graph(["A", "B"], false),
    new Set([{ id: "A" }, { id: "B" }]),
    new Set([{ id: "B" }, { id: "A" }]),
  ].map(write)
  expect(verify(cell, { events, maxStates: 4 })).toMatchObject({ status: "checked", states: 4 })
})

it("preserves the selected member when equal-looking items trade places in a set or map", () => {
  const first = { name: "same" }
  const second = { name: "same" }
  const selected = (members: object[], target: object) =>
    write({
      items: new Set(members),
      prices: new Map(members.map((item) => [item, 2])),
      selected: target,
    })
  const events = [
    selected([first, second], first),
    selected([second, first], first),
    selected([first, second], { name: "same" }),
  ]
  expect(verify(cell, { events })).toMatchObject({ status: "checked", states: 3 })
})

it("keys errors by name, message, cause and enumerable fields and patterns by source and flags", () => {
  const error = () => Object.assign(new Error("lost", { cause: new Error("offline") }), { code: 1 })
  const pattern = /a/g
  pattern.lastIndex = 3
  const events = [
    error(),
    error(),
    Object.assign(error(), { name: "Timeout" }),
    Object.assign(error(), { message: "other" }),
    Object.assign(error(), { code: 2 }),
    Object.assign(error(), { cause: new Error("rejected") }),
    pattern,
    /a/g,
    /a/i,
    /b/g,
  ].map(write)
  expect(verify(cell, { events })).toMatchObject({ status: "checked", states: 9 })
})

it("requests a custom key for unsupported state without executing state accessors", () => {
  const value = {
    get surprise(): never {
      throw new Error("getter executed")
    },
  }
  const events = [write(value)]
  expect(() => verify(cell, { events })).toThrow(/key function/)
  const error = Object.defineProperty(new Error("invalid"), "cause", {
    get() {
      throw new Error("getter executed")
    },
  })
  expect(() => verify(cell, { events: [write(error)] })).toThrow(/key function/)
  expect(
    verify(cell, { events, key: ({ data: { value } }) => (value === null ? "empty" : "full") }),
  ).toMatchObject({ status: "checked", states: 2 })
})

it("treats a terminal model as a single reachable state", () => {
  const done = machine({ initial: "", states: { "": {} } })
  expect(verify(done)).toEqual({
    status: "checked",
    states: 1,
    steps: 0,
    covered: [],
    uncovered: [],
  })
  expect(mermaid(done)).toContain('state "∅" as s0')
})

it("exports declared edges with generated Mermaid identifiers and escaped labels", () => {
  const tags = machine({
    initial: 'a"b',
    states: { 'a"b': { "go\n%%": "end" }, end: {} },
  })
  expect(mermaid(tags)).toBe(
    [
      "stateDiagram-v2",
      '  state "a#34;b" as s0',
      '  state "end" as s1',
      "  [*] --> s0",
      "  s0 --> s1 : go#10;#37;#37;",
    ].join("\n"),
  )
})

it("generates a shortest runnable example for each covered edge, including a self transition", () => {
  const door = machine({
    initial: "outside",
    states: {
      outside: { queue: "waiting", unlock: "inside" },
      waiting: { admit: "inside" },
      inside: { visit: to("inside"), leave: "outside" },
    },
  })
  const { covered } = verify(door)
  expect(covered.find((edge) => edge.event === "visit")?.trace).toEqual([
    { type: "unlock" },
    { type: "visit" },
  ])
  for (const edge of covered) {
    expect(replay(door, edge.trace).at(-1)).toMatchObject({
      prev: { state: edge.from },
      event: { type: edge.event },
      step: { status: "accepted", state: edge.to },
    })
  }
})

it("distinguishes a declared exit, a missing sample and a guard that strands a visit", () => {
  const door = machine<{
    state: { outside: void; inside: void; offline: void }
    event: { enter: void; exit: { locked: boolean } }
  }>()({
    initial: "outside",
    starts: ["offline"],
    states: {
      outside: { enter: "inside" },
      inside: {
        exit: to("outside", (_, payload) => (payload.locked ? refuse("locked") : undefined)),
      },
      offline: {},
    },
  })
  const graph = analyze(door)
  expect(graph.unreachable).toEqual(["offline"])
  expect(graph.terminal).toEqual(["offline"])
  expect(graph.pathTo("inside")?.map((e) => e.event)).toEqual(["enter"])
  expect(graph.pathTo("offline")).toBeUndefined()
  const goal = ({ state }: { state: string }) => state === "outside"
  expect(verify(door, { goal, events: ["enter"] })).toMatchObject({
    status: "limited",
    reason: "events",
    missing: ["exit"],
    trace: [{ type: "enter" }],
  })
  expect(
    verify(door, { goal, events: ["enter", { type: "exit", data: { locked: true } }] }),
  ).toMatchObject({
    status: "stranded",
    state: "inside",
    trace: [{ type: "enter" }],
    uncovered: [{ from: "inside", to: "outside" }],
  })
  expect(
    verify(door, { goal, events: ["enter", { type: "exit", data: { locked: false } }] }),
  ).toMatchObject({ status: "checked", uncovered: [] })
})

it("keeps an update and a restart with equal target data distinct in coverage", () => {
  const counter = machine<{ state: { counting: void }; event: { tick: { reset: boolean } } }>()({
    initial: "counting",
    states: { counting: { tick: [stay((_, e) => (e.reset ? skip : undefined)), to("counting")] } },
  })
  const report = verify(counter, { events: [{ type: "tick", data: { reset: false } }] })
  expect(report.covered.map((edge) => edge.kind)).toEqual(["stay"])
  expect(report.uncovered.map((edge) => edge.kind)).toEqual(["enter"])
  expect(mermaid(counter)).toContain("tick (stay)")
})

it("preserves the error and the shortest event sequence to a crashing handler", () => {
  const bug = new Error("bad receipt")
  const checkout = machine<{
    state: { open: void; paid: void }
    event: { pay: void; print: void }
  }>()({
    initial: "open",
    states: {
      open: { pay: "paid" },
      paid: {
        print: stay(() => {
          throw bug
        }),
      },
    },
  })
  const report = verify(checkout)
  if (report.status !== "crashed") throw new Error(report.status)
  expect(report.cause).toBe(bug)
  expect(report.trace).toEqual([{ type: "pay" }, { type: "print" }])
  expect(() => replay(checkout, report.trace)).toThrow(bug)
})

it("handles large unordered sets without hitting the call-stack argument limit", () => {
  const big = new Set<number>()
  for (let i = 0; i < 160_000; i++) big.add(i)
  const bag = machine<{ state: { hold: { readonly items: Set<number> } }; event: {} }>()({
    initial: { state: "hold", data: { items: big } },
    states: { hold: {} },
  })
  expect(verify(bag, { events: [] })).toMatchObject({ status: "checked", states: 1 })
})
