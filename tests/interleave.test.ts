import { emit } from "../src/output.js"
import { checkout, desk } from "../examples/quote.js"
import { test, expect } from "vitest"
import { state, machine, refuse, stay } from "../src/index.js"
import { interleave, replay } from "../src/verify.js"
import { pipeline } from "../examples/release.js"

test("discovery and compile can race. Both results replay, and expanding dependencies first fixes it", () => {
  const trials = (expandFirst: boolean) =>
    interleave(pipeline, {
      lanes: [["compile"], [{ _tag: "discover", tests: ["A", "B"], expandFirst }]],
      after: [{ _tag: "fail", test: "B" }],
      observe: ({ state }) => state.started.includes("package"),
    })
  const race = trials(false)
  expect(race._tag).toBe("different")
  if (race._tag !== "different") throw Error("missing counterexample")
  expect(race.first.state.started).toEqual(["package", "A", "B"])
  expect(race.other.state.started).toEqual(["A", "B"])
  for (const sample of [race.first, race.other]) {
    expect(replay(pipeline, sample.trace).at(-1)?.step).toMatchObject({ state: sample.state })
    expect(sample.outputs).toEqual([{ _tag: "failure", test: "B" }])
  }
  expect(trials(true)).toMatchObject({ _tag: "same", schedules: 2, steps: 6 })
})

test("insertion order alone does not make concurrent map and set updates a race", () => {
  const collection = state<{ names: Set<string>; ids: Map<string, number> }>()
  const store = machine(
    { _tag: "open", names: new Set<string>(), ids: new Map<string, number>() },
    {
      open: collection({
        add: stay(({ names, ids }, { name }: { name: string }) => ({
          names: new Set(names).add(name),
          ids: new Map(ids).set(name, name.length),
        })),
      }),
    },
  )
  const add = (name: string) => ({ _tag: "add", name }) as const
  expect(interleave(store, { lanes: [[add("A")], [add("B")]] })).toMatchObject({
    _tag: "same",
    schedules: 2,
  })
})

test("a custom state key keeps output order observable and comparison errors return a witness", () => {
  class Amount {
    constructor(readonly value: number) {}
  }
  const total = machine<{
    state: { _tag: "open"; amount: Amount }
    event: { _tag: "add"; n: number }
  }>()({
    initial: { _tag: "open", amount: new Amount(0) },
    states: {
      open: {
        add: stay(({ amount }, { n }) =>
          emit({ amount: new Amount(amount.value + n) }, { _tag: "added", n }),
        ),
      },
    },
  })
  const lanes = [[{ _tag: "add", n: 1 }], [{ _tag: "add", n: 2 }]] as const
  expect(interleave(total, { lanes })).toMatchObject({
    _tag: "crashed",
    trace: lanes.flat(),
    cause: expect.any(TypeError),
  })
  expect(interleave(total, { lanes, key: (s) => s.amount.value })._tag).toBe("different")
  expect(interleave(total, { lanes: [lanes[0], lanes[0]], key: (s) => s.amount.value })._tag).toBe(
    "same",
  )
  const cause = new Error("bad key")
  expect(
    interleave(total, {
      lanes,
      key: () => {
        throw cause
      },
    }),
  ).toMatchObject({ _tag: "crashed", cause, trace: lanes.flat() })
})

test("within-feed order is fixed, even with empty feeds and a fixed setup", () => {
  const ledger = machine(
    { _tag: "open", sequence: "" },
    {
      open: state<{ sequence: string }>()({
        record: stay(({ sequence }, { text }: { text: string }) => ({ sequence: sequence + text })),
      }),
    },
  )
  const record = (text: string) => ({ _tag: "record", text }) as const
  const all = new Set<string>()
  const result = interleave(ledger, {
    before: [record("(")],
    lanes: [[record("a"), record("b")], [], [record("1"), record("2")], [record("X")]],
    after: [record(")")],
    observe: ({ state }) => {
      all.add(state.sequence)
      return state.sequence.length
    },
  })
  expect(result).toMatchObject({ _tag: "same", schedules: 30, steps: 210 })
  expect(all.size).toBe(30)
  for (const sequence of all) {
    expect(sequence).toMatch(/^\(.*a.*b.*\)$/)
    expect(sequence).toMatch(/^\(.*1.*2.*\)$/)
  }
})

test("identical final state can conceal different external requests or refusals", () => {
  const store = machine("open", {
    open: {
      send: stay((_, { n }: { n: number }) => emit({}, { _tag: "request", n })),
      deny: stay((_, { n }: { n: number }) => refuse(n)),
    },
  })
  for (const _tag of ["send", "deny"] as const) {
    const lanes = [[{ _tag, n: 1 }], [{ _tag, n: 2 }]]
    expect(interleave(store, { lanes })._tag).toBe("different")
    expect(interleave(store, { lanes, observe: ({ state }) => state })._tag).toBe("same")
  }
})

test("empty, oversized and factorial schedules never produce a false equivalence", () => {
  const m = machine({ initial: "ready", states: { ready: { tick: "ready" } } })
  expect(interleave(m, { lanes: [] })).toMatchObject({ _tag: "same", steps: 0, schedules: 1 })
  const lanes = Array.from({ length: 20 }, () => ["tick"] as const)
  expect(interleave(m, { lanes, maxSchedules: 2 })).toMatchObject({
    _tag: "limited",
    reason: "maxSchedules",
    steps: 40,
  })
  expect(interleave(m, { lanes, maxSteps: 39 })).toMatchObject({
    _tag: "limited",
    reason: "maxSteps",
    steps: 20,
  })
  expect(interleave(m, { lanes: [Array<"tick">(200000).fill("tick")] })).toMatchObject({
    _tag: "limited",
    steps: 0,
  })
  expect(() => interleave(m, { lanes, maxSteps: Infinity })).toThrow(/maxSteps/)
  expect(() => interleave(m, { lanes, maxSchedules: -1 })).toThrow(/maxSchedules/)
})

test("a throwing branch returns exactly its failing prefix", () => {
  const m = machine(
    { _tag: "gate", ok: false },
    {
      gate: state<{ ok: boolean }>()({
        open: stay(() => ({ ok: true })),
        read: stay(({ ok }) => {
          if (!ok) throw Error("closed")
          return { ok }
        }),
      }),
    },
  )
  expect(interleave(m, { lanes: [["open"], ["read"]], after: ["read"] })).toMatchObject({
    _tag: "crashed",
    schedules: 1,
    trace: [{ _tag: "read" }],
    cause: Error("closed"),
  })
})

test("both quote models agree on the receipt across deadline races, including a zero quote", () => {
  for (const amount of [0, 8]) {
    const fromData = interleave(desk, {
      lanes: [[{ _tag: "quote", amount }], ["timeout"]],
      after: ["checkout"],
    })
    const fromTable = interleave(checkout, {
      lanes: [[{ _tag: "quote.done", value: amount }], ["deadline.after"]],
      after: ["checkout"],
    })
    if (fromData._tag !== "different" || fromTable._tag !== "different")
      throw Error("missing price race")
    for (const key of ["first", "other"] as const) {
      const state = fromTable[key].state
      if (state._tag !== "charged") throw Error("expected charge")
      expect(state.price).toBe(fromData[key].state.receipt)
      expect(state.price).toBe(key === "first" ? amount : 12)
    }
  }
  expect(checkout.can(checkout.initial, "checkout")).toBe(false)
  expect(desk.can(desk.initial, "checkout")).toBe(true)
})

test("large after sequences within maxSteps do not exceed the argument limit", () => {
  const m = machine({ initial: "ready", states: { ready: { tick: "ready" } } })
  const after = Array<"tick">(160_000).fill("tick")
  expect(interleave(m, { lanes: [], after, maxSteps: 160_000 })).toMatchObject({
    _tag: "same",
    schedules: 1,
    steps: 160_000,
  })
})
