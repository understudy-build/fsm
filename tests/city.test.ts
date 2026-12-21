import { waitFor } from "../src/wait.js"
import { record } from "./record.js"
import { expect, expectTypeOf, test } from "vitest"
import * as f from "../src/index.js"
import { replay, simulate } from "../src/verify.js"
import { search } from "../examples/city.js"

test("the latest city owns the only live lookup and its plain outcome replays", async () => {
  const events: f.EventOf<typeof search>[] = []
  const requests = new Map<
    string,
    { signal: AbortSignal; job: PromiseWithResolvers<{ place: string }> }
  >()
  const app = f
    .actor(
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
    .start()
  app.at("idle")!.search({ city: "Paris" })
  const old = app.at("loading")!.search
  old({ city: "Lyon" })
  expect(await old({ city: "stale" })).toEqual({ lookup: { _tag: "stale" } })
  expect(Array.from(requests.keys())).toEqual(["Paris", "Lyon"])
  expect(requests.get("Paris")!.signal.aborted).toBe(true)
  requests.get("Paris")!.job.resolve({ place: "Eiffel Tower" })
  requests.get("Lyon")!.job.resolve({ place: "Fourvière" })
  expect(await waitFor(app, "ready")).toEqual({ _tag: "ready", place: "Fourvière" })
  expect(events).toEqual([
    { _tag: "search", city: "Paris" },
    { _tag: "search", city: "Lyon" },
    { _tag: "lookup.done", value: { place: "Fourvière" } },
  ])
  expect(replay(search, events).at(-1)?.step).toMatchObject({ state: app.get() })
  const sim = simulate(search)
  sim.send({ _tag: "search", city: "Paris" })
  const first = sim.job("lookup")
  sim.send({ _tag: "search", city: "Lyon" })
  expect(first.resolve({ place: "Eiffel Tower" })).toBe(false)
  expect(sim.job("lookup").input).toBe("Lyon")
  sim.job("lookup").resolve({ place: "Fourvière" })
  expect(simulate(search, sim.trace).get()).toEqual(app.get())
  app.stop()
})

test("trusted rows keep extra fields, protect the tag and never fill plain rows", () => {
  const input = { city: "Paris", extra: true }
  const loading = search.next.search(input)
  expect(loading.state).toEqual({ _tag: "loading", ...input })
  const value = { place: "Paris", extra: true }
  expect(loading.next["lookup.done"]({ value }).state).toEqual({ _tag: "ready", ...value })
  // @ts-expect-error an untyped producer cannot replace the destination tag
  expect(loading.next["lookup.done"]({ value: { place: "Paris", _tag: "forged" } }).state).toEqual({
    _tag: "ready",
    place: "Paris",
  })
  expect(loading.next["lookup.fail"]({ error: input }).state).toEqual({ _tag: "failed" })
})

test("a bare task result supplies data even when it looks like a reducer decision", () => {
  const request = f.machine("busy", {
    busy: { load: f.task({ done: "complete", fail: "failed" }) },
    complete: f.state<{ reason: string }>()({}),
    failed: {},
  })
  const value = f.refuse("unavailable")
  const step = request.next["load.done"]({ value })
  expect(step.state).toEqual({ _tag: "complete", reason: "unavailable" })
})
