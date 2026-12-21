import { batch, type Item } from "../src/batch.js"
import { waitFor } from "../src/wait.js"
import { expect, expectTypeOf, test } from "vitest"
import * as f from "../src/index.js"
import { simulate } from "../src/verify.js"

const build = f.machine("testing", {
  testing: {
    cancel: "idle",
    check: batch<number>()(["unit", "api", "ui"], {
      done: f.to("ready", (_, results) => ({ results })),
      fail: f.to("failed", (_, error) => ({ id: error.id })),
    }),
  },
  idle: { run: "testing" },
  ready: f.state<{ results: readonly Item<string, number>[] }>()({}),
  failed: f.state<{ id: string }>()({}),
})
test("batch settlements are independent and ordered by ID selection", () => {
  const sim = simulate(build)
  const ui = sim.job("check", "ui")
  expectTypeOf(ui.input).toEqualTypeOf<"ui">()
  expect(ui.item).toBe("ui")
  ui.resolve(3)
  sim.job("check", "unit").resolve(1)
  sim.job("check", "api").resolve(2)
  expect(sim.get()).toEqual({
    _tag: "ready",
    results: [
      { id: "unit", value: 1 },
      { id: "api", value: 2 },
      { id: "ui", value: 3 },
    ],
  })
  expect(simulate(build, sim.trace).get()).toEqual(sim.get())
})
test("batch failure cancels siblings, and late settlement cannot finish another visit", () => {
  const sim = simulate(build)
  const old = sim.job("check", "api")
  sim.send("cancel")
  sim.send("run")
  expect(old.resolve(1)).toBe(false)
  const sibling = sim.job("check", "ui")
  sim.job("check", "unit").reject("bad")
  expect(sibling.signal.aborted).toBe(true)
  expect(sibling.resolve(3)).toBe(false)
  expect(sim.get()).toEqual({ _tag: "failed", id: "unit" })
})
test("a real batch cancels siblings on the first rejected item", async () => {
  const signals: AbortSignal[] = []
  const app = f
    .actor(build, {
      tasks: {
        check: async (id, scope) => {
          signals.push(scope.signal)
          if (id === "api") throw Error("offline")
          return new Promise<number>(() => {})
        },
      },
    })
    .start()
  expect(await waitFor(app, "failed")).toEqual({ _tag: "failed", id: "api" })
  expect(signals.every((s) => s.aborted)).toBe(true)
  app.stop()
})
test("empty batches settle without a service call", () => {
  const empty = f.machine("start", {
    start: { load: batch([], { done: "done", fail: "error" }) },
    done: {},
    error: {},
  })
  expect(simulate(empty).get()).toEqual({ _tag: "done" })
  expect(() => batch(["a", "a"], { done: "done", fail: "error" })).toThrow("distinct")
})

test("changing ordered IDs replaces the batch, an equal selection keeps each pending item", () => {
  const selections: string[][] = []
  const checks = f.machine(
    { _tag: "testing", ids: ["one", "two"] },
    {
      testing: f.state<{ ids: string[] }>()({
        edit: f.stay((_, { ids }: { ids: string[] }) => ({ ids })),
        check: batch<number>()(
          ({ ids }) => {
            selections.push(ids)
            return ids
          },
          ({ to }) => ({
            done: to("done", (_, items) => ({
              total: items.reduce((sum, item) => sum + item.value, 0),
            })),
            fail: to("failed", (_, { id }) => ({ id })),
          }),
        ),
      }),
      done: f.state<{ total: number }>()({}),
      failed: f.state<{ id: string }>()({}),
    },
  )
  const sim = simulate(checks)
  const first = sim.job("check", "one")
  sim.send({ _tag: "edit", ids: ["one", "two"] })
  expect(sim.job("check", "one").id).toBe(first.id)
  sim.send({ _tag: "edit", ids: ["two", "one"] })
  expect(first.resolve(1)).toBe(false)
  expect(sim.job("check", "one").id).not.toBe(first.id)
  expect(selections).toEqual([
    ["one", "two"],
    ["one", "two"],
    ["two", "one"],
  ])
  sim.job("check", "two").resolve(2)
  sim.job("check", "one").resolve(1)
  expect(sim.get()).toEqual({ _tag: "done", total: 3 })
  const failed = simulate(checks)
  failed.job("check", "two").reject("offline")
  expect(failed.get()).toEqual({ _tag: "failed", id: "two" })
})

test("duplicate IDs cannot replace a live batch, even on re-entry", () => {
  const checks = f.machine("idle", {
    idle: { run: "busy" },
    busy: f.state<{ ids: string[] }>()({
      run: "busy",
      check: batch<number>()("ids", {
        done: "done",
        fail: f.to("failed", (_, { id }) => ({ id })),
      }),
    }),
    done: {},
    failed: f.state<{ id: string }>()({}),
  })
  const sim = simulate(checks)
  const bad = { _tag: "run" as const, ids: ["api", "api"] }
  expect(() => sim.send(bad)).toThrow("distinct")
  expect(sim.get()).toEqual({ _tag: "idle" })
  sim.send({ _tag: "run", ids: ["api"] })
  const job = sim.job("check", "api")
  expect(() => sim.send(bad)).toThrow("distinct")
  expect(job.resolve(0)).toBe(true)
  expect(sim.get()._tag).toBe("done")
  expect(simulate(checks, sim.trace).get()).toEqual(sim.get())
})

test("leaving a batch cancels every item on hosts without AbortSignal.any", () => {
  const signals: AbortSignal[] = []
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any")
  const errors: unknown[] = []
  try {
    Reflect.deleteProperty(AbortSignal, "any")
    const app = f
      .actor(build, {
        onError: (cause) => errors.push(cause),
        tasks: {
          check: (_, { signal }) => {
            signals.push(signal)
            return new Promise<number>(() => {})
          },
        },
      })
      .start()
    app.attempt("cancel")
    app.stop()
  } finally {
    if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor)
  }
  expect(errors).toEqual([])
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true, true])
})
