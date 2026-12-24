import { expect, expectTypeOf, onTestFinished, test } from "vitest"

import { search } from "../examples/city.js"
import * as f from "../src/index.js"
import { replay, simulate } from "../src/verify.js"
import { waitFor } from "../src/workflow.js"
import { at } from "./record.js"
import { record } from "./record.js"

test("the ready view gets its data from the lookup and can search again", async () => {
  const app = f.actor(search)
  onTestFinished(() => app.stop())
  const result = await app.view.send.search!({ city: "Paris" }).tasks.lookup
  const { view } = app
  if (view.state !== "ready" || result.status !== "done") throw new Error("Lookup did not finish")
  expectTypeOf(view.data).toEqualTypeOf<{ place: string }>()
  expect(view.data).toBe(result.value)
  expect(view.data.place).toBe("Eiffel Tower")
  await view.send.search({ city: "Lyon" }).settled
  expect(app.get()).toEqual({ state: "ready", data: { place: "Fourvière" } })
})

test("the latest city owns the only live lookup and its plain outcome replays", async () => {
  const events: f.EventOf<typeof search>[] = []
  const requests = new Map<
    string,
    { signal: AbortSignal; job: PromiseWithResolvers<{ place: string }> }
  >()
  const app = f.actor(
    record(search, ({ event }) => events.push(event)),
    {
      tasks: {
        lookup(city, { signal }) {
          expectTypeOf(city).toEqualTypeOf<string>()
          const job = Promise.withResolvers<{ place: string }>()
          requests.set(city, { signal, job })
          return job.promise
        },
      },
    },
  )
  app.view.send.search!({ city: "Paris" })
  const old = app.view.send.search!
  old({ city: "Lyon" })
  expect(await old({ city: "stale" }).settled).toEqual({ lookup: { status: "stale" } })
  expect(Array.from(requests.keys())).toEqual(["Paris", "Lyon"])
  expect(requests.get("Paris")!.signal.aborted).toBe(true)
  requests.get("Paris")!.job.resolve({ place: "Eiffel Tower" })
  requests.get("Lyon")!.job.resolve({ place: "Fourvière" })
  expect(await waitFor(app, "ready")).toEqual({ state: "ready", data: { place: "Fourvière" } })
  expect(events).toEqual([
    { type: "search", data: { city: "Paris" } },
    { type: "search", data: { city: "Lyon" } },
    { type: "lookup.done", data: { place: "Fourvière" } },
  ])
  expect(replay(search, events).at(-1)?.step).toMatchObject({ ...app.get() })
  const sim = simulate(search)
  sim.send("search", { city: "Paris" })
  const first = sim.job("lookup")
  sim.send("search", { city: "Lyon" })
  expect(first.resolve({ place: "Eiffel Tower" })).toBe(false)
  expect(sim.job("lookup").input).toBe("Lyon")
  sim.job("lookup").resolve({ place: "Fourvière" })
  expect(simulate(search, sim.trace).get()).toEqual(app.get())
  app.stop()
})

test("the loading and ready states keep the original values and a bare failure stores nothing", () => {
  const input = { city: "Paris", extra: true }
  // @ts-expect-error loading declares no extra field
  const loading = search.next.search(input)
  expect(at(loading)).toEqual({ state: "loading", data: input })
  const value = { place: "Paris", extra: true }
  // @ts-expect-error ready declares no extra field
  expect(at(loading.next["lookup.done"](value))).toEqual({ state: "ready", data: value })
  const lookalike = { place: "Paris", state: "loading" }
  // @ts-expect-error ready declares no state field
  expect(at(loading.next["lookup.done"](lookalike))).toEqual({ state: "ready", data: lookalike })
  expect(at(loading.next["lookup.fail"]({ error: input }))).toEqual({ state: "failed" })
})

test("a bare task result supplies data even when it looks like a reducer decision", () => {
  const request = f.machine("busy", {
    busy: { load: f.task({ done: "complete", fail: "failed" }) },
    complete: f.data<{ reason: string }>,
    failed: {},
  })
  const value = f.refuse("unavailable")
  // @ts-expect-error a refusal carries a symbol that complete does not declare
  const step = request.next["load.done"](value)
  expect(step).toMatchObject({ status: "accepted", state: "complete", data: value })
})
