import { test, expect } from "vitest"

import { checkout, desk } from "../examples/quote.js"
import { pipeline } from "../examples/release.js"
import { on, data, machine, refuse, stay, to } from "../src/index.js"
import { interleave, replay } from "../src/verify.js"
import { emit } from "../src/workflow.js"
import { at } from "./record.js"

test("discovery and compile can race. Both results replay, and expanding dependencies first fixes it", () => {
  const trials = (expandFirst: boolean) =>
    interleave(pipeline, {
      lanes: [["compile"], [{ type: "discover", data: { tests: ["A", "B"], expandFirst } }]],
      after: [{ type: "fail", data: { test: "B" } }],
      observe: ({ data }) => data.started.includes("package"),
    })
  const race = trials(false)
  expect(race.status).toBe("different")
  if (race.status !== "different") throw Error("missing counterexample")
  expect(race.first.data.started).toEqual(["package", "A", "B"])
  expect(race.other.data.started).toEqual(["A", "B"])
  for (const sample of [race.first, race.other]) {
    expect(replay(pipeline, sample.trace).at(-1)?.step).toMatchObject({ ...at(sample) })
    expect(sample.outputs).toEqual([{ _tag: "failure", test: "B" }])
  }
  expect(trials(true)).toMatchObject({ status: "same", schedules: 2, steps: 6 })
})

test("insertion order alone does not make concurrent map and set updates a race", () => {
  const collection = data<{ names: Set<string>; ids: Map<string, number> }>
  const store = machine(
    { state: "open", data: { names: new Set<string>(), ids: new Map<string, number>() } },
    {
      open: on(collection, {
        add: stay(({ names, ids }, { name }: { name: string }) => ({
          names: new Set(names).add(name),
          ids: new Map(ids).set(name, name.length),
        })),
      }),
    },
  )
  const add = (name: string) => ({ type: "add", data: { name } }) as const
  expect(interleave(store, { lanes: [[add("A")], [add("B")]] })).toMatchObject({
    status: "same",
    schedules: 2,
  })
})

test("a custom state key keeps output order observable and comparison errors return a witness", () => {
  class Amount {
    constructor(readonly value: number) {}
  }
  const total = machine<{ state: { open: { amount: Amount } }; event: { add: { n: number } } }>()({
    initial: { state: "open", data: { amount: new Amount(0) } },
    states: {
      open: {
        add: stay(({ amount }, { n }) =>
          emit({ amount: new Amount(amount.value + n) }, { type: "added", n }),
        ),
      },
    },
  })
  const lanes = [[{ type: "add", data: { n: 1 } }], [{ type: "add", data: { n: 2 } }]] as const
  expect(interleave(total, { lanes })).toMatchObject({
    status: "crashed",
    trace: lanes.flat(),
    cause: expect.any(TypeError),
  })
  expect(interleave(total, { lanes, key: (s) => s.data.amount.value }).status).toBe("different")
  expect(
    interleave(total, { lanes: [lanes[0], lanes[0]], key: (s) => s.data.amount.value }).status,
  ).toBe("same")
  const cause = new Error("bad key")
  expect(
    interleave(total, {
      lanes,
      key: () => {
        throw cause
      },
    }),
  ).toMatchObject({ status: "crashed", cause, trace: lanes.flat() })
})

test("within-feed order is fixed, even with empty feeds and a fixed setup", () => {
  const ledger = machine(
    { state: "open", data: { sequence: "" } },
    {
      open: on(data<{ sequence: string }>, {
        record: stay(({ sequence }, { text }: { text: string }) => ({ sequence: sequence + text })),
      }),
    },
  )
  const record = (text: string) => ({ type: "record", data: { text } }) as const
  const all = new Set<string>()
  const result = interleave(ledger, {
    before: [record("(")],
    lanes: [[record("a"), record("b")], [], [record("1"), record("2")], [record("X")]],
    after: [record(")")],
    observe: ({ data }) => {
      all.add(data.sequence)
      return data.sequence.length
    },
  })
  expect(result).toMatchObject({ status: "same", schedules: 30, steps: 210 })
  expect(all.size).toBe(30)
  for (const sequence of all) {
    expect(sequence).toMatch(/^\(.*a.*b.*\)$/)
    expect(sequence).toMatch(/^\(.*1.*2.*\)$/)
  }
})

test("identical final state can conceal different external requests or refusals", () => {
  const store = machine("open", {
    open: {
      send: stay((_, { n }: { n: number }) => emit(undefined, { type: "request", n })),
      deny: stay((_, { n }: { n: number }) => refuse(n)),
    },
  })
  for (const type of ["send", "deny"] as const) {
    const lanes = [[{ type, data: { n: 1 } }], [{ type, data: { n: 2 } }]]
    expect(interleave(store, { lanes }).status).toBe("different")
    expect(interleave(store, { lanes, observe: ({ state }) => state }).status).toBe("same")
  }
})

test("empty, oversized and factorial schedules never produce a false equivalence", () => {
  const m = machine({ initial: "ready", states: { ready: { tick: to("ready") } } })
  expect(interleave(m, { lanes: [] })).toMatchObject({ status: "same", steps: 0, schedules: 1 })
  const lanes = Array.from({ length: 20 }, () => ["tick"] as const)
  expect(interleave(m, { lanes, maxSchedules: 2 })).toMatchObject({
    status: "limited",
    reason: "maxSchedules",
    steps: 40,
  })
  expect(interleave(m, { lanes, maxSteps: 39 })).toMatchObject({
    status: "limited",
    reason: "maxSteps",
    steps: 20,
  })
  expect(interleave(m, { lanes: [Array<"tick">(200000).fill("tick")] })).toMatchObject({
    status: "limited",
    steps: 0,
  })
  expect(() => interleave(m, { lanes, maxSteps: Infinity })).toThrow(/maxSteps/)
  expect(() => interleave(m, { lanes, maxSchedules: -1 })).toThrow(/maxSchedules/)
})

test("a throwing branch returns exactly its failing prefix", () => {
  const m = machine(
    { state: "gate", data: { ok: false } },
    {
      gate: on(data<{ ok: boolean }>, {
        open: stay(() => ({ ok: true })),
        read: stay(({ ok }) => {
          if (!ok) throw Error("closed")
          return { ok }
        }),
      }),
    },
  )
  expect(interleave(m, { lanes: [["open"], ["read"]], after: ["read"] })).toMatchObject({
    status: "crashed",
    schedules: 1,
    trace: [{ type: "read" }],
    cause: Error("closed"),
  })
})

test("both quote models agree on the receipt across deadline races, including a zero quote", () => {
  for (const amount of [0, 8]) {
    const fromData = interleave(desk, {
      lanes: [[{ type: "quote", data: { amount } }], ["timeout"]],
      after: ["checkout"],
    })
    const fromTable = interleave(checkout, {
      lanes: [[{ type: "quote.done", data: amount }], ["deadline.after"]],
      after: ["checkout"],
    })
    if (fromData.status !== "different" || fromTable.status !== "different")
      throw Error("missing price race")
    for (const key of ["first", "other"] as const) {
      const state = at(fromTable[key])
      if (state.state !== "charged") throw Error("expected charge")
      expect(state.data.price).toBe(fromData[key].data.receipt)
      expect(state.data.price).toBe(key === "first" ? amount : 12)
    }
  }
  expect(checkout.can(checkout.initial, "checkout")).toBe(false)
  expect(desk.can(desk.initial, "checkout")).toBe(true)
})

test("large after sequences within maxSteps do not exceed the argument limit", () => {
  const m = machine({ initial: "ready", states: { ready: { tick: to("ready") } } })
  const after = Array<"tick">(160_000).fill("tick")
  expect(interleave(m, { lanes: [], after, maxSteps: 160_000 })).toMatchObject({
    status: "same",
    schedules: 1,
    steps: 160_000,
  })
})
