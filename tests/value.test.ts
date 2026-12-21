import { waitFor } from "../src/wait.js"
import { expect, expectTypeOf, test } from "vitest"
import * as f from "../src/index.js"
import { simulate, replay } from "../src/verify.js"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<string>()({
    search: "loading",
    lookup: f.task({ input: "value", done: "ready", fail: "idle" }),
  }),
  ready: f.state<number>()({ search: "loading" }),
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
  expect(await waitFor(app, "ready")).toEqual(sim.get())
  app.stop()
})
test("false, zero and null are payloads and object rows keep their named arguments", () => {
  const choice = f.machine("idle", {
    idle: { check: "flag", clear: "empty", count: "count" },
    flag: f.state<boolean>()({}),
    empty: f.state<null>()({}),
    count: f.state<{ value: number }>()({}),
  })
  expect(choice.next.check(false).state.value).toBe(false)
  expect(choice.next.clear(null).state.value).toBeNull()
  expect(choice.next.count({ value: 0 }).state.value).toBe(0)
  const event = { _tag: "search" as const, value: "Paris", extra: true }
  expect(search.step("idle", event).state).toEqual({ _tag: "loading", value: "Paris", extra: true })
  const big = f.machine("idle", { idle: { set: "held" }, held: f.state<bigint>()({}) })
  expect(big.next.set(42n).state).toEqual({ _tag: "held", value: 42n })
})

test("a primitive child exit keeps its value through pure and live parent completion", () => {
  const vote = f.machine("open", {
    open: { choose: "chosen" },
    chosen: f.state<"yes" | "no">()({}),
  })
  const model = f.machine("voting", {
    voting: { ballot: f.child(vote, { done: { chosen: "result" } }) },
    result: f.state<string>()({}),
  })
  const step = f.position(model).advance("ballot", (child) => {
    if (!child.is("open")) throw Error("Expected an open ballot")
    return child.next.choose("yes")
  })
  expect(step.state).toEqual({ _tag: "result", value: "yes" })
  const app = f.actor(model).start()
  app.children.ballot!.at("open")!.choose("yes")
  expect(app.get()).toEqual(step.state)
  app.stop()
})
