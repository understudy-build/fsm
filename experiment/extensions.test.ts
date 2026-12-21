import * as f from "@local/fsm"
import { simulate } from "@local/fsm/verify"
import { it, expect, expectTypeOf } from "vitest"
import { batch } from "@local/fsm/batch"
import { emit } from "@local/fsm/output"
import { run } from "./extensions.js"
it("observes batch completion and termination through the public subpaths", run)
it("keeps timer and service events in simulation without application callbacks", () => {
  const machine = f.machine("idle", {
    idle: { go: "busy" },
    busy: { lookup: f.task({ done: "cooldown", fail: "idle" }) },
    cooldown: { finish: f.after(25, "idle") },
  })
  const trace = simulate(machine)
  trace.send("go")
  trace.job("lookup").resolve()
  trace.advance(25)
  expect(trace.steps.map((s) => s.event._tag)).toEqual(["go", "lookup.done", "finish.after"])
  expect(trace.get()._tag).toBe("idle")
})
import { virtualClock } from "@local/fsm/verify"
import { timed } from "./output.js"
it("delivers startup and timer outputs without a public send", () => {
  const clock = virtualClock()
  const log: string[] = []
  const app = f.actor(timed, { clock, onOutput: (item) => log.push(item._tag) }).start()
  clock.advance(20)
  expect(log).toEqual(["loaded", "expired"])
  app.stop()
  const replay = simulate(timed)
  replay.advance(20)
  expect(replay.outputs.map((item) => item._tag)).toEqual(log)
})

it("preserves the batch item ID on failed sends", async () => {
  const model = f.machine("idle", {
    idle: { go: "busy" },
    busy: { check: batch<string>()(["a", "b"], { done: "idle", fail: "idle" }) },
  })
  const app = f
    .actor(model, {
      tasks: {
        check: async (id) => {
          if (id === "a") throw Error("offline")
          return "ok"
        },
      },
    })
    .start()
  const result = await app.at("idle")!.go()
  if (result._tag !== "failed") throw Error(result._tag)
  expectTypeOf(result.error.id).toEqualTypeOf<"a" | "b">()
  expect(result.error).toEqual({ id: "a", cause: Error("offline") })
  app.stop()
})

it("infers workflow outputs and refusals from an explicit state and event contract", async () => {
  const model = f.machine<{
    state: f.Cases<{ idle: void; busy: void }>
    event: f.Cases<{ go: void; deny: void }>
  }>()({
    initial: "idle",
    states: {
      idle: {
        go: f.request(
          f.to("busy", () => emit({}, { _tag: "report" })),
          { until: ["busy"] },
        ),
        deny: f.request(
          f.to("busy", () => f.refuse("no")),
          { until: ["busy"] },
        ),
      },
      busy: {},
    },
  })
  expectTypeOf<f.ReasonOf<typeof model>>().toEqualTypeOf<"no">()
  // @ts-expect-error the workflow emits a report and requires a handler
  f.actor(model)
  const reports: string[] = []
  const app = f.actor(model, { onOutput: (item) => reports.push(item._tag) }).start()
  expect(await app.at("idle")!.deny()).toEqual({ _tag: "refused", reason: "no" })
  expect(await app.at("idle")!.go()).toEqual({ _tag: "busy" })
  expect(reports).toEqual(["report"])
  app.stop()
})
