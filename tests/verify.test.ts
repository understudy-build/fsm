import { emit } from "../src/output.js"
import { expect, expectTypeOf, it } from "vitest"
import { type Cases, machine, refuse, skip, stay, to } from "../src/index.js"
import { analyze, mermaid, replay, verify } from "../src/verify.js"

const light = machine({
  initial: "off",
  states: { off: { turnOn: "on" }, on: { turnOff: "off" } },
})

it("tries every bare event from each reachable state, including ignored attempts", () => {
  expect(verify(light)).toEqual({
    _tag: "checked",
    states: 2,
    steps: 4,
    covered: [
      { kind: "enter", from: "off", event: "turnOn", to: "on", trace: [{ _tag: "turnOn" }] },
      {
        kind: "enter",
        from: "on",
        event: "turnOff",
        to: "off",
        trace: [{ _tag: "turnOn" }, { _tag: "turnOff" }],
      },
    ],
    uncovered: [],
  })
  expect(
    verify(light, {
      depth: 1,
      transitions: {
        handled: ({ step }) => step._tag !== "ignored",
      },
    }),
  ).toMatchObject({
    _tag: "broken",
    kind: "transition",
    invariant: "handled",
    trace: [{ _tag: "turnOff" }],
    state: { _tag: "off" },
  })
})

it("inspects edges returning from the last frontier before pruning known states", () => {
  const report = verify(light, {
    depth: 1,
    transitions: {
      irreversible: ({ step }) => step._tag !== "accepted" || step.state._tag !== "off",
    },
  })
  expect(report).toMatchObject({
    _tag: "broken",
    kind: "transition",
    invariant: "irreversible",
    trace: [{ _tag: "turnOn" }, { _tag: "turnOff" }],
  })
})

type Wallet = { readonly _tag: "open"; readonly balance: number }
type Spend = { readonly _tag: "spend"; readonly amount: number }
type Receipt = { readonly _tag: "paid"; readonly amount: number }

const wallet = machine<{ state: Wallet; event: Spend; output: Receipt; reason: "insufficient" }>()({
  initial: { _tag: "open", balance: 5 },
  states: {
    open: {
      spend: to("open", ({ balance }, { amount }) =>
        amount > balance
          ? refuse("insufficient")
          : emit({ balance: balance - amount }, { _tag: "paid", amount }),
      ),
    },
  },
})
const spend = (amount: number): Spend => ({ _tag: "spend", amount })

it("finds the shortest sampled counterexample and can replay it through the real transitions", () => {
  const report = verify(wallet, {
    events: [spend(1), spend(3), spend(2)],
    invariants: { reserve: ({ balance }) => balance > 0 },
  })
  if (report._tag !== "broken") throw new Error(report._tag)
  expect(report).toMatchObject({
    kind: "state",
    invariant: "reserve",
    state: { _tag: "open", balance: 0 },
    trace: [spend(3), spend(2)],
  })
  expectTypeOf(report.trace).toEqualTypeOf<readonly Spend[]>()
  expect(replay(wallet, report.trace).at(-1)).toEqual({
    prev: { _tag: "open", balance: 2 },
    event: spend(2),
    step: {
      _tag: "accepted",
      kind: "enter",
      state: report.state,
      outputs: [{ _tag: "paid", amount: 2 }],
    },
  })
})

it("counts a guarded choice by destination, and keeps tags distinct with a custom key", () => {
  const door = machine<{
    state: Cases<{ closed: void; denied: void; open: void }>
    event: Cases<{ push: { authorized: boolean }; reset: void }>
  }>()({
    initial: "closed",
    states: {
      closed: { push: [to("open", (_, event) => (event.authorized ? {} : skip)), "denied"] },
      denied: { reset: "closed" },
      open: {},
    },
  })
  const report = verify(door, {
    events: [{ _tag: "push", authorized: false }, "reset"],
    key: () => 0,
  })
  expect(report).toMatchObject({
    _tag: "checked",
    states: 2,
    uncovered: [{ from: "closed", event: "push", to: "open" }],
  })
  // @ts-expect-error The payloadless reset event cannot supply an authorized flag for push.
  verify(door)
})

it("checks initial invariants even with no events or step budget", () => {
  expect(
    verify(wallet, { events: [], maxSteps: 0, invariants: { empty: ({ balance }) => balance === 0 } }),
  ).toMatchObject({
    _tag: "broken",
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
        if (step._tag !== "refused") return true
        expectTypeOf(step.reason).toEqualTypeOf<"insufficient">()
        return false
      },
    },
  })
  expect(refused).toMatchObject({
    _tag: "broken",
    trace: [spend(6)],
    covered: [],
    uncovered: wallet.edges,
  })
  expect(verify(wallet, { events: [spend(0)], depth: 0 })).toMatchObject({ _tag: "checked", states: 1 })
  const free = verify(wallet, {
    events: [spend(0)],
    depth: 0,
    transitions: {
      positive: ({ step }) =>
        step._tag !== "accepted" || step.outputs.every((receipt) => receipt.amount > 0),
    },
  })
  expect(free).toMatchObject({
    _tag: "broken",
    trace: [spend(0)],
    covered: wallet.edges,
    uncovered: [],
  })
  expect(replay(wallet, [spend(6), spend(2)]).at(-1)?.step).toMatchObject({
    _tag: "accepted",
    state: { balance: 3 },
  })
})

it("distinguishes uncovered edges from missing samples and exhausted budgets", () => {
  expect(verify(wallet, { events: ({ balance }) => [spend(balance + 1)] })).toEqual({
    _tag: "checked",
    states: 1,
    steps: 1,
    covered: [],
    uncovered: wallet.edges,
  })
  expect(verify(wallet, { events: [] })).toMatchObject({ _tag: "limited", reason: "events", steps: 0 })
  expect(verify(light, { events: ["turnOn"] })).toMatchObject({
    _tag: "limited",
    reason: "events",
    uncovered: [{ from: "on", event: "turnOff", to: "off" }],
  })
  expect(verify(light, { depth: 0 })).toMatchObject({
    _tag: "limited",
    reason: "depth",
    states: 1,
    steps: 2,
  })
  expect(verify(wallet, { events: [spend(-1)], maxStates: 2 })).toMatchObject({
    _tag: "limited",
    reason: "maxStates",
    states: 2,
  })
  expect(verify(wallet, { events: Array(100_000).fill(spend(0)), maxSteps: 3 })).toMatchObject({
    _tag: "limited",
    reason: "maxSteps",
    steps: 3,
  })
  expect(() => verify(light, { depth: -1 })).toThrow(RangeError)
  expect(() => verify(light, { maxStates: 0 })).toThrow(RangeError)
  expect(() => verify(light, { maxSteps: Infinity })).toThrow(RangeError)
})

it("preserves payload requirements in verification and replay", () => {
  expect(verify(wallet, { events: [spend(1)] })).toMatchObject({ _tag: "checked", states: 6 })
  // @ts-expect-error Required amounts cannot be synthesized from a tag.
  verify(wallet)
  // @ts-expect-error Payloaded machines require explicit samples.
  verify(wallet, { depth: 0 })
  // @ts-expect-error A bare spend event would bypass the amount requirement.
  verify(wallet, { events: ["spend"] })
  // @ts-expect-error A replay also needs the amount.
  replay(wallet, ["spend"])
  // @ts-expect-error Samples must belong to this model.
  verify(light, { events: ["blink"] })
})

type Cell = { readonly _tag: "cell"; readonly value: unknown }
type Write = { readonly _tag: "write"; readonly value: unknown }
const cell = machine<{ state: Cell; event: Write }>()({
  initial: { _tag: "cell", value: null },
  states: { cell: { write: to("cell", (_, { value }) => ({ value })) } },
})
const write = (value: unknown): Write => ({ _tag: "write", value })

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
    _tag: "checked",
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
  expect(verify(cell, { events, maxStates: 4 })).toMatchObject({ _tag: "checked", states: 4 })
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
  expect(verify(cell, { events })).toMatchObject({ _tag: "checked", states: 3 })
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
  expect(verify(cell, { events })).toMatchObject({ _tag: "checked", states: 9 })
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
    verify(cell, { events, key: ({ value }) => (value === null ? "empty" : "full") }),
  ).toMatchObject({
    _tag: "checked",
    states: 2,
  })
})

it("treats a terminal model as a single reachable state", () => {
  const done = machine({ initial: "", states: { "": {} } })
  expect(verify(done)).toEqual({ _tag: "checked", states: 1, steps: 0, covered: [], uncovered: [] })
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
      inside: { visit: "inside", leave: "outside" },
    },
  })
  const { covered } = verify(door)
  expect(covered.find((edge) => edge.event === "visit")?.trace).toEqual([
    { _tag: "unlock" },
    { _tag: "visit" },
  ])
  for (const edge of covered) {
    expect(replay(door, edge.trace).at(-1)).toMatchObject({
      prev: { _tag: edge.from },
      event: { _tag: edge.event },
      step: { _tag: "accepted", state: { _tag: edge.to } },
    })
  }
})

it("distinguishes a declared exit, a missing sample and a guard that strands a visit", () => {
  const door = machine<{
    state: Cases<{ outside: void; inside: void; offline: void }>
    event: Cases<{ enter: void; exit: { locked: boolean } }>
  }>()({
    initial: "outside",
    states: {
      outside: { enter: "inside" },
      inside: { exit: to("outside", (_, event) => (event.locked ? refuse("locked") : {})) },
      offline: {},
    },
  })
  const graph = analyze(door)
  expect(graph.unreachable).toEqual(["offline"])
  expect(graph.terminal).toEqual(["offline"])
  expect(graph.pathTo("inside")?.map((e) => e.event)).toEqual(["enter"])
  expect(graph.pathTo("offline")).toBeUndefined()
  const goal = (state: { _tag: string }) => state._tag === "outside"
  expect(verify(door, { goal, events: ["enter"] })).toMatchObject({
    _tag: "limited",
    reason: "events",
    missing: ["exit"],
    trace: [{ _tag: "enter" }],
  })
  expect(verify(door, { goal, events: ["enter", { _tag: "exit", locked: true }] })).toMatchObject({
    _tag: "stranded",
    state: { _tag: "inside" },
    trace: [{ _tag: "enter" }],
    uncovered: [{ from: "inside", to: "outside" }],
  })
  expect(verify(door, { goal, events: ["enter", { _tag: "exit", locked: false }] })).toMatchObject({
    _tag: "checked",
    uncovered: [],
  })
})

it("keeps an update and a restart with equal target data distinct in coverage", () => {
  const counter = machine<{
    state: Cases<{ counting: void }>
    event: Cases<{ tick: { reset: boolean } }>
  }>()({
    initial: "counting",
    states: { counting: { tick: [stay((_, e) => (e.reset ? skip : {})), "counting"] } },
  })
  const report = verify(counter, { events: [{ _tag: "tick", reset: false }] })
  expect(report.covered.map((edge) => edge.kind)).toEqual(["stay"])
  expect(report.uncovered.map((edge) => edge.kind)).toEqual(["enter"])
  expect(mermaid(counter)).toContain("tick (stay)")
})

it("preserves the error and the shortest event sequence to a crashing handler", () => {
  const bug = new Error("bad receipt")
  const checkout = machine<{
    state: Cases<{ open: void; paid: void }>
    event: Cases<{ pay: void; print: void }>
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
  if (report._tag !== "crashed") throw new Error(report._tag)
  expect(report.cause).toBe(bug)
  expect(report.trace).toEqual([{ _tag: "pay" }, { _tag: "print" }])
  expect(() => replay(checkout, report.trace)).toThrow(bug)
})

it("handles large unordered sets without hitting the call-stack argument limit", () => {
  const big = new Set<number>()
  for (let i = 0; i < 160_000; i++) big.add(i)
  const bag = machine<{
    state: { readonly _tag: "hold"; readonly items: Set<number> }
    event: never
  }>()({
    initial: { _tag: "hold", items: big },
    states: { hold: {} },
  })
  expect(verify(bag, { events: [] })).toMatchObject({ _tag: "checked", states: 1 })
})
