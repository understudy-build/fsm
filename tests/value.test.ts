import { expect, expectTypeOf, test } from "vitest"
import * as f from "../src/index.js"
import { simulate, replay } from "../src/verify.js"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.value<string>()({
    search: "loading",
    lookup: f.task({ input: "value", done: "ready", fail: "idle" }),
  }),
  ready: f.value<number>()({ search: "loading" }),
})

test("primitive actions and task replies preserve plain tagged wire records", async () => {
  const pending = search.next.search("Paris")
  expect(pending.state).toEqual({ _tag: "loading", value: "Paris" })
  expect(pending.next["lookup.done"]({ value: 0 }).state).toEqual({ _tag: "ready", value: 0 })
  const sim = simulate(search)
  sim.send({ _tag: "search", value: "Paris" })
  expectTypeOf(sim.job("lookup").input).toEqualTypeOf<string>()
  sim.job("lookup").resolve(5)
  expect(sim.get()).toEqual({ _tag: "ready", value: 5 })
  expect(
    replay(
      search,
      sim.steps.map((s) => s.event),
    ).at(-1)?.step,
  ).toMatchObject({ state: sim.get() })
  const app = f.actor(search, { tasks: { lookup: async (city) => city.length } }).start()
  app.at("idle")!.search("Paris")
  expect(await f.waitFor(app, "ready")).toEqual(sim.get())
  app.stop()
})
test("false, zero and null are payloads and object rows keep their named arguments", () => {
  const choice = f.machine("idle", {
    idle: { check: "flag", clear: "empty", count: "count" },
    flag: f.value<boolean>()({}),
    empty: f.value<null>()({}),
    count: f.state<{ value: number }>().pick(["value"])({}),
  })
  expect(choice.next.check(false).state.value).toBe(false)
  expect(choice.next.clear(null).state.value).toBeNull()
  expect(choice.next.count({ value: 0 }).state.value).toBe(0)
  // Extra keys on wire events are dropped for value() rows, and missing values fail fast.
  expect(search.step("idle", { _tag: "search", value: "Paris", extra: true } as never).state).toEqual({
    _tag: "loading",
    value: "Paris",
  })
  expect(() => search.next.search(undefined as never)).toThrow(/Expected value/)
  const big = f.machine("idle", { idle: { set: "held" }, held: f.value<bigint>()({}) })
  expect(big.next.set(42n).state).toEqual({ _tag: "held", value: 42n })
})
