import { expect, it } from "vitest"

import { call } from "../src/activities.js"
import { parallel } from "../src/compose.js"
import * as f from "../src/index.js"
import { when } from "../src/workflow.js"

it("keeps the call name separate from string data", () => {
  const form = f.machine("idle", {
    idle: { edit: f.to("editing", () => f.start("focus", "draft")) },
    editing: f.on(f.data<string>, { focus: call(() => {}) }),
  })
  expect(form.next.edit()).toMatchObject({
    state: "editing",
    data: "draft",
    starts: [{ name: "focus" }],
  })
})

it("runs a call on an initial automatic transition once per actor, never during pure evaluation", () => {
  const sink = f.resource("sink", f.data<{ write(): void }>)
  const startup = f.machine("idle", {
    idle: {
      enter: when(
        () => true,
        f.to("active", () => f.start("write", undefined)),
      ),
    },
    active: { write: f.resourceCall(sink)((sink) => sink.write()) },
  })
  let writes = 0
  const destination = f.slot({
    write() {
      writes++
    },
  })
  expect(startup.initial).toEqual({ state: "active" })
  const actor = f.actor(startup, { resources: { sink: destination }, run: "observed" })
  expect(writes).toBe(0)
  actor.subscribe(() => {})()
  expect(writes).toBe(1)
  actor.subscribe(() => {})()
  expect(writes).toBe(1)
  actor.stop()
})

it("keeps a resource named signal distinct from the cancellation signal", () => {
  const signal = f.resource("signal", f.data<{ send(value: AbortSignal): void }>)
  const client = f.machine("ready", {
    ready: {
      submit: f.stay(() => f.start("write", undefined)),
      write: f.resourceCall(signal)((wire, { signal }) => wire.send(signal)),
    },
  })
  const signals: AbortSignal[] = []
  const actor = f.actor(client, {
    resources: {
      signal: f.slot({
        send(value: AbortSignal) {
          signals.push(value)
        },
      }),
    },
  })
  actor.attempt("submit")
  expect(signals).toHaveLength(1)
  expect(signals[0]).toBeInstanceOf(AbortSignal)
  actor.stop()
})

it("reports an unavailable initial call before the first observer, without replay", () => {
  const sink = f.resource("sink", f.data<{ write(): void }>)
  const startup = f.machine("idle", {
    idle: {
      enter: when(
        () => true,
        f.to("active", () => f.start("write", undefined)),
      ),
    },
    active: {
      tick: f.stay(),
      write: f.resourceCall(sink)((sink) => sink.write(), { fail: "missed" }),
    },
    missed: {},
  })
  let writes = 0
  const destination = f.slot({
    write() {
      writes++
    },
  })
  const actor = f.actor(startup, { resources: { sink: destination }, run: "observed" })
  actor.attempt("tick")
  expect(actor.get().state).toBe("missed")
  actor.subscribe(() => {})()
  expect(writes).toBe(0)
  actor.stop()
})

it("runs a region's automatic entry call once per entry", () => {
  let writes = 0
  const pane = f.machine("idle", {
    idle: {
      enter: when(
        () => true,
        f.to("active", () => f.start("write", undefined)),
      ),
    },
    active: {
      write: call(() => {
        writes++
      }),
    },
  })
  const window = f.machine("open", {
    open: parallel({ pane })({ close: "closed" }),
    closed: { show: "open" },
  })
  const actor = f.actor(window, { run: "observed" })
  const leave = actor.subscribe(() => {})
  expect(writes).toBe(1)
  leave()
  actor.subscribe(() => {})
  expect(writes).toBe(1)
  actor.attempt("close")
  actor.attempt("show")
  expect(writes).toBe(2)
  actor.stop()
})
