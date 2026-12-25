import * as f from "@understudy-build/fsm"
import { batch } from "@understudy-build/fsm/activities"
import { simulate } from "@understudy-build/fsm/verify"
import { emit, waitFor } from "@understudy-build/fsm/workflow"
import { it, expect, expectTypeOf } from "vitest"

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
  expect(trace.steps.map((s) => s.event.type)).toEqual(["go", "lookup.done", "finish.after"])
  expect(trace.get().state).toBe("idle")
})
import { virtualClock } from "@understudy-build/fsm/verify"

import { timed } from "./output.js"
it("delivers startup and timer outputs without a public send", () => {
  const clock = virtualClock()
  const log: string[] = []
  const app = f.actor(timed, { clock, onOutput: (item) => log.push(item.type) })
  clock.advance(20)
  expect(log).toEqual(["loaded", "expired"])
  app.stop()
  const replay = simulate(timed)
  replay.advance(20)
  expect(replay.outputs.map((item) => item.type)).toEqual(log)
})

it("preserves the batch item ID on failed sends", async () => {
  const model = f.machine("idle", {
    idle: f.on(f.discard, { go: "busy" }),
    busy: { check: batch<string>()(["a", "b"], { done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, {
    tasks: {
      check: async (id) => {
        if (id === "a") throw Error("offline")
        return "ok"
      },
    },
  })
  const { check } = await app.view.send.go!().settled
  if (check.status !== "failed") throw Error(check.status)
  expectTypeOf(check.error.id).toEqualTypeOf<"a" | "b">()
  expect(check.error).toEqual({ id: "a", cause: Error("offline") })
  app.stop()
})

it("infers workflow outputs and refusals from an explicit state and event contract", async () => {
  const model = f.machine<{ state: { idle: void; busy: void }; event: { go: void; deny: void } }>()(
    {
      initial: "idle",
      states: {
        idle: {
          go: f.to("busy", () => emit(undefined, { type: "report" })),
          deny: f.to("busy", () => f.refuse("no")),
        },
        busy: {},
      },
    },
  )
  expectTypeOf<f.ReasonOf<typeof model>>().toEqualTypeOf<"no">()
  // @ts-expect-error the workflow emits a report and requires a handler
  f.actor(model)
  const reports: string[] = []
  const app = f.actor(model, { onOutput: (item) => reports.push(item.type) })
  expect(await waitFor(app.view.send.deny!(), "busy")).toEqual({ status: "refused", reason: "no" })
  expect(await waitFor(app.view.send.go!(), "busy")).toEqual({ status: "done", state: "busy" })
  expect(reports).toEqual(["report"])
  app.stop()
})
