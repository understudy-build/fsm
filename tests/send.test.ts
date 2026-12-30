import assert from "node:assert/strict"

import { expect, expectTypeOf, it } from "vitest"
import { reactive } from "vue"

import { child, observe } from "../src/compose.js"
import * as f from "../src/index.js"
import { simulate, virtualClock } from "../src/verify.js"
import { emit, waitFor, when } from "../src/workflow.js"
import { at } from "./record.js"

const post = f.machine("draft", {
  draft: {
    submit: f.to("saving", (_, { title }: { title: string }) =>
      title ? { title } : f.refuse("missing title"),
    ),
    discard: "gone",
  },
  saving: f.on(f.data<{ title: string }>, {
    rename: f.stay((_, { title }: { title: string }) => ({ title })),
    save: f.task(f.data<number>, { input: "title", done: "saved", fail: "failed" }),
    audit: f.task({ input: "title", done: f.stay(({ title }) => ({ title })), fail: "failed" }),
  }),
  saved: {},
  failed: {},
  gone: {},
})

function open(save: () => Promise<number> = async () => 7) {
  const app = f.actor(post, { tasks: { save, audit: async () => {} } })
  const { view } = app
  if (!view.is("draft")) throw Error("expected a draft")
  return { app, draft: view }
}

it("returns a plain step at once and hands out its tasks separately", async () => {
  const { app, draft } = open()
  const step = draft.send.submit({ title: "A" })
  expect(step).toEqual({
    status: "accepted",
    kind: "enter",
    state: "saving",
    data: { title: "A" },
    outputs: [],
  })
  expect(structuredClone(step)).toEqual(step)
  expect(step).not.toHaveProperty("then")
  expect(await step.tasks.save).toEqual({ status: "done", value: 7 })
  app.stop()
})

it("matches a send by status and passes its original handle to the selected arm", async () => {
  const { app, draft } = open()
  const step = draft.send.submit({ title: "A" })
  const outcome = step.match({
    accepted: (sent) => {
      expect(sent).toBe(step)
      return waitFor(sent, "saved")
    },
    otherwise: ({ status }) => {
      throw Error(status)
    },
  })
  expect(await outcome).toMatchObject({ status: "done", state: "saved" })
  const value = await step.tasks.save
  expect(value.match({ done: ({ value }) => value, otherwise: () => 0 })).toBe(7)
  expect((await step.settled).save).toBe(value)
  expect({ ...value }).toStrictEqual({ status: "done", value: 7 })
  expect(structuredClone(value)).toStrictEqual({ status: "done", value: 7 })
  const stale = draft.send.submit({ title: "B" })
  expect(stale.match({ accepted: () => "sent", otherwise: ({ status }) => status })).toBe("stale")
  expect((await stale.tasks.save).match({ otherwise: ({ status }) => status })).toBe("stale")
  app.stop()
})

const poll = f.machine("reading", {
  reading: { read: f.task({ done: "waiting", fail: "waiting" }) },
  waiting: { again: "reading" },
})

it("runs work from creation until stop, whether or not anyone subscribes", async () => {
  const signals: AbortSignal[] = []
  const app = f.actor(poll, {
    tasks: { read: (_, { signal }) => (signals.push(signal), new Promise(() => {})) },
  })
  expect(signals).toHaveLength(1)
  app.subscribe(() => {})()
  expect(signals[0]!.aborted).toBe(false)
  app.stop()
  expect(signals[0]!.aborted).toBe(true)
})

it("runs observed work only while someone subscribes", () => {
  const signals: AbortSignal[] = []
  const app = f.actor(poll, {
    run: "observed",
    initial: "waiting",
    tasks: { read: (_, { signal }) => (signals.push(signal), new Promise(() => {})) },
  })
  app.view.send.again!()
  expect(signals).toHaveLength(0)
  const leave = app.subscribe(() => {})
  expect(signals.map((signal) => signal.aborted)).toEqual([false])
  leave()
  expect(signals.map((signal) => signal.aborted)).toEqual([true])
  expect(app.get()).toEqual({ state: "reading" })
  app.stop()
})

it("answers a send made before anyone subscribes with what its task does later", async () => {
  const job = f.machine("idle", {
    idle: { start: "busy" },
    busy: { retry: f.to("busy"), work: f.task(f.data<number>, { done: "done", fail: "idle" }) },
    done: {},
  })
  let runs = 0
  const app = f.actor(job, { run: "observed", tasks: { work: async () => ++runs } })
  const start = app.view.send.start!()
  const retry = app.view.send.retry!()
  // The second visit replaced the first before either could start.
  expect(await start.tasks.work).toEqual({ status: "cancelled" })
  expect(runs).toBe(0)
  app.subscribe(() => {})
  expect(await retry.tasks.work).toEqual({ status: "done", value: 1 })
  expect(app.get()).toEqual({ state: "done", data: 1 })
  app.stop()
})

it("follows a send once a subscriber lets its work run", async () => {
  const job = f.machine("idle", {
    idle: { start: "busy" },
    busy: { work: f.task({ done: "done", fail: "idle" }) },
    done: {},
  })
  const app = f.actor(job, { run: "observed", tasks: { work: async () => {} } })
  const finished = waitFor(app.view.send.start!(), "done")
  app.subscribe(() => {})
  expect(await finished).toEqual({ status: "done", state: "done" })
  app.stop()
})

it("reads a refusal synchronously, and every task of the send reports it", async () => {
  const { app, draft } = open()
  const step = draft.send.submit({ title: "" })
  const reason = step.match({
    refused: ({ reason }) => reason,
    otherwise: ({ status }) => {
      throw Error(status)
    },
  })
  expectTypeOf(reason).toEqualTypeOf<"missing title">()
  expect(reason).toBe("missing title")
  expect(app.view).toBe(draft)

  // A refusal settles each task before the send returns.
  const first = await Promise.race([step.tasks.save, "still pending"])
  expect(first).toEqual({ status: "refused", reason })
  const results = await step.settled
  for (const result of Object.values(results)) {
    expect(result.match({ refused: ({ reason }) => reason, otherwise: () => null })).toBe(reason)
  }
  app.stop()
})

it("resolves the tasks of a send from an ended visit as stale", async () => {
  const { app, draft } = open()
  draft.send.discard()
  const step = draft.send.submit({ title: "A" })
  expect(step.status).toBe("stale")
  expect(await step.tasks.save).toEqual({ status: "stale" })
  expect(await draft.send.submit({ title: "A" }).settled).toEqual({
    save: { status: "stale" },
    audit: { status: "stale" },
  })
  app.stop()
})

it.each([true, false])(
  "tells every task that a send went stale in its own guard (%s)",
  async (selected) => {
    const form = f.machine("draft", {
      draft: { submit: "saving" },
      saving: {
        save: f.task({
          when: (): boolean => {
            app.stop()
            return selected
          },
          done: "saved",
          fail: "draft",
        }),
      },
      saved: {},
    })
    const app = f.actor(form, { tasks: { save: async () => {} } })
    const step = app.view.send.submit!()
    if (step.status !== "stale") throw Error(step.status)
    const task = await step.tasks.save
    expectTypeOf(task.status).toEqualTypeOf<"stale">()
    expect(task.status).toBe("stale")
  },
)

it("settles every task by name without rejecting", async () => {
  const { app, draft } = open(() => Promise.reject("offline"))
  const { save, audit } = await draft.send.submit({ title: "A" }).settled
  expect(save).toEqual({ status: "failed", error: "offline" })
  expect(audit).toEqual({ status: "cancelled" })
  expect(await draft.send.discard().settled).toEqual({})
  app.stop()
})

it("reports a queued send's refusal through both its task and waitFor", async () => {
  const model = f.machine("off", {
    off: { on: "on" },
    on: { load: f.to("loading", () => f.refuse("busy")) },
    loading: { read: f.task({ done: "on", fail: "on" }) },
  })
  const lamp = f.actor(model, { tasks: { read: async () => {} } })
  const loads: Promise<unknown>[] = []
  const seen: string[] = []
  lamp.subscribe(() => {
    if (!lamp.view.is("on")) return
    const step = lamp.view.send.load()
    seen.push(step.status)
    if (step.status === "queued") loads.push(step.tasks.read, waitFor(step, "loading"))
  })
  lamp.view.send.on!()
  expect(seen).toEqual(["queued"])
  const refused = { status: "refused", reason: "busy" }
  expect(await Promise.all(loads)).toEqual([refused, refused])
  lamp.stop()
})

it("offers a task on a route that can stay, and skips it when the task does not start", async () => {
  const form = f.machine(
    { state: "edit", data: { tries: 0 } },
    {
      edit: f.on(f.data<{ tries: number }>, {
        submit: [f.stay(({ tries }) => (tries ? f.skip : { tries: 1 })), "saving"],
      }),
      saving: { save: f.task(f.data<void>, { done: "saved", fail: "saved" }) },
      saved: {},
    },
  )
  const app = f.actor(form, { tasks: { save: async () => {} } })
  const submit = app.view.send.submit!
  const first = await submit().tasks.save
  expectTypeOf<"skipped">().toExtend<typeof first.status>()
  expect(first).toEqual({ status: "skipped" })
  expect(await submit().tasks.save).toEqual({ status: "done", value: undefined })
  app.stop()
})

it("follows the task that a stay keeps or restarts", async () => {
  const replies = [Promise.withResolvers<number>(), Promise.withResolvers<number>()]
  const titles: string[] = []
  const app = f.actor(post, {
    initial: { state: "saving", data: { title: "A" } },
    tasks: {
      save: (title) => replies[titles.push(title) - 1]!.promise,
      audit: () => new Promise(() => {}),
    },
  })
  const { view } = app
  if (!view.is("saving")) throw Error("expected saving")
  const same = view.send.rename({ title: "A" })
  const next = view.send.rename({ title: "B" })
  expect(titles).toEqual(["A", "B"])
  replies[1]!.resolve(2)
  expect(await same.tasks.save).toEqual({ status: "cancelled" })
  expect(await next.tasks.save).toEqual({ status: "done", value: 2 })
  app.stop()
})

it("lands two sends captured from one view across a stay, then rejects them after the visit", () => {
  const { app } = open()
  app.view.send.submit!({ title: "A" })
  const { view } = app
  if (!view.is("saving")) throw Error("expected saving")
  const { send } = view
  expect(send.rename({ title: "B" }).status).toBe("accepted")
  expect(send.rename({ title: "C" }).status).toBe("accepted")
  expect(app.get()).toEqual({ state: "saving", data: { title: "C" } })
  app.stop()
  expect(send.rename({ title: "D" }).status).toBe("stale")
})

it("reads the live view from the actor and calls events that may be unavailable", () => {
  const { app } = open()
  expect(app.view).toBe(app.view)
  expect(app.view.send.rename?.({ title: "early" })).toBeUndefined()
  // @ts-expect-error submit is not available in every state
  expect(() => app.view.send.rename({ title: "early" })).toThrow(TypeError)
  expect(app.view.send.discard?.().status).toBe("accepted")
  expect(at(app.view)).toEqual({ state: "gone" })
  expect(observe(app).get()).toBe(app.view)
  app.stop()
})

it.each([
  { retry: true, state: "again", finished: { status: "cancelled" } },
  { retry: false, state: "done", finished: { status: "done", state: "done" } },
])("ends a wait by the branch taken, not by the ones offered: $state", async (expected) => {
  const work = f.machine("idle", {
    idle: { start: "busy" },
    busy: { finish: [f.to("again", (_, retry: boolean) => (retry ? undefined : f.skip)), "done"] },
    again: { load: f.task({ done: "done", fail: "idle" }) },
    done: {},
  })
  const app = f.actor(work, { tasks: { load: () => new Promise(() => {}) } })
  const finished = waitFor(app.view.send.start!(), "done")
  app.view.send.finish!(expected.retry)
  expect(app.get().state).toBe(expected.state)
  expect(await finished).toEqual(expected.finished)
  app.stop()
})

it.each(["finish", "cancel"] as const)(
  "%s ends a wait in a state that starts its own task",
  async (event) => {
    const never = () => new Promise<never>(() => {})
    const work = f.machine("idle", {
      idle: {
        start: "busy",
        poll: f.task({ done: "done", fail: "done" }),
      },
      busy: { finish: "done", cancel: "idle" },
      done: { audit: f.task({ done: "idle", fail: "idle" }) },
    })
    const app = f.actor(work, { tasks: { poll: never, audit: never } })
    const finished = waitFor(app.view.send.start!(), ["done", "idle"])
    app.view.send[event]!()
    expect(await finished).toEqual({ status: "done", ...app.get() })
    app.stop()
  },
)

it("reports a send as stale when a startup output stops the actor first", async () => {
  const door = f.machine("new", {
    new: {
      ready: when(
        () => true,
        f.to("shut", () => emit(undefined, "ready")),
      ),
    },
    shut: { open: "open" },
    open: { creak: f.task({ done: "shut", fail: "shut" }) },
  })
  const app = f.actor(door, {
    run: "observed",
    tasks: { creak: async () => {} },
    onOutput: () => app.stop(),
  })
  const step = app.view.send.open!()
  expect(step).toEqual({ status: "stale" })
  expect(await step.tasks.creak).toEqual({ status: "stopped" })
  expect(app.get()).toEqual({ state: "shut" })
})

it("reports an error in a send that a starting task makes, and keeps the subscription", async () => {
  const errors: unknown[] = []
  const seen: string[] = []
  const model = f.machine("idle", {
    idle: {
      break: f.to("done", () => {
        throw Error("broken")
      }),
      finish: "done",
      load: f.task({ done: "done", fail: "done" }),
    },
    done: {},
  })
  const app: f.ActorOf<typeof model> = f.actor(model, {
    run: "observed",
    onError: (error) => errors.push(error),
    tasks: {
      load() {
        seen.push(app.view.send.break!().status)
        return new Promise(() => {})
      },
    },
  })
  app.subscribe(({ state }) => seen.push(state))
  expect(errors).toEqual([Error("broken")])
  expect(() => app.view.send.break!()).toThrow("broken")
  app.view.send.finish!()
  expect(seen).toEqual(["queued", "done"])
  app.stop()
})

it("lists the outcome of a task named __proto__", async () => {
  const model = f.machine("idle", {
    idle: { go: "busy" },
    busy: { ["__proto__"]: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { ["__proto__"]: async () => {} } })
  const settled = await app.view.send.go!().settled
  expect(Object.entries(settled)).toEqual([["__proto__", { status: "done" }]])
  app.stop()
})

it("ends a wait on entry even when nobody observes the actor", async () => {
  const door = f.machine("shut", { shut: { open: "open" }, open: {} })
  const app = f.actor(door, { run: "observed" })
  expect(await waitFor(app.view.send.open!(), "open")).toEqual({ status: "done", state: "open" })
})

const toast = f.machine("hidden", {
  hidden: { show: "shown" },
  shown: f.on(f.data<string>, {
    show: f.to("shown"),
    next: "leaving",
    hide: f.after(100, "hidden"),
  }),
  leaving: { slide: "hidden", slid: f.after(50, "hidden") },
})

it("follows a send through states without tasks and through later sends nobody waits for", async () => {
  const clock = virtualClock()
  const app = f.actor(toast, { clock })
  const seen = waitFor(app.view.send.show!("Saved"), "leaving")
  const gone = waitFor(app.view.send.show!("Saved again"), ["hidden"])
  // The second wait takes over: its send started the visit that the first one cared about.
  expect(await seen).toEqual({ status: "cancelled" })
  app.view.send.next!()
  clock.advance(50)
  expect(await gone).toEqual({ status: "done", state: "hidden" })
  app.stop()
})

it("waits for two sends in either order", async () => {
  const app = f.actor(toast, { clock: virtualClock() })
  const [first, second] = [app.view.send.show!("A"), app.view.send.show!("B")]
  const [b, a] = [waitFor(second, "hidden"), waitFor(first, "hidden")]
  expect(await a).toEqual({ status: "cancelled" })
  app.stop()
  expect(await b).toEqual({ status: "stopped" })
})

it("sees the states that a send passed through before it returned", async () => {
  const app = f.actor(toast, { clock: virtualClock() })
  app.subscribe(({ state }) => {
    if (state === "shown") app.view.send.next!()
  })
  const step = app.view.send.show!("Saved")
  expect(app.get()).toEqual({ state: "leaving" })
  expect(await waitFor(step, "shown")).toEqual({ status: "done", state: "shown", data: "Saved" })
  app.stop()
})

it("does not repeat an earlier state to someone who watches the actor", async () => {
  const app = f.actor(toast, { clock: virtualClock() })
  const step = app.view.send.show!("Saved")
  app.view.send.next!()
  const shown = waitFor(app, "shown")
  const first = waitFor(step, "hidden")
  app.view.send.slide!()
  app.view.send.show!("Next")
  expect(await shown).toEqual({ state: "shown", data: "Next" })
  expect(await first).toEqual({ status: "done", state: "hidden" })
  app.stop()
})

it("follows a queued send from the moment it runs", async () => {
  const app = f.actor(toast, { clock: virtualClock() })
  const waits: Promise<{ status: string }>[] = []
  app.subscribe(({ state }) => {
    if (state !== "shown") return
    const { send } = app.view
    waits.push(waitFor(send.next!(), ["leaving"]), waitFor(send.show!("late"), ["shown"]))
  })
  app.view.send.show!("Saved")
  expect(await Promise.all(waits)).toEqual([
    { status: "done", state: "leaving" },
    // The first send left the visit that the second one belongs to.
    { status: "stale" },
  ])
  app.stop()
})

it("types and returns the end of a send that changed nothing", async () => {
  const { app, draft } = open()
  const refused = await waitFor(draft.send.submit({ title: "" }), ["saved", "failed"])
  expect(refused).toEqual({ status: "refused", reason: "missing title" })
  if (refused.status === "refused") expectTypeOf(refused.reason).toEqualTypeOf<"missing title">()
  if (refused.status === "done") expectTypeOf(refused.state).toEqualTypeOf<"saved" | "failed">()
  app.stop()
  expect(await waitFor(draft.send.submit({ title: "A" }), "saved")).toEqual({ status: "stale" })
  // @ts-expect-error the machine has no such state
  void waitFor(draft.send.submit({ title: "A" }), "savd")
})

it("rejects a wait that starts too late to know what the send went through", async () => {
  const app = f.actor(toast, { clock: virtualClock() })
  const step = app.view.send.show!("Saved")
  await Promise.resolve()
  expect(() => waitFor(step, "hidden")).toThrow("Call waitFor right after its send")
  app.stop()
})

it("settles and starts a wait behind a proxy, while a copy says why it cannot", async () => {
  const { app, draft } = open()
  const step = draft.send.submit({ title: "" })
  const held = reactive({ step })
  const landed = waitFor(step, "saved")
  const same = waitFor(held.step as typeof step, "saved")
  expect(await held.step.settled).toEqual(await step.settled)
  expect(held.step.settled).toBe(held.step.settled)
  expect(await same).toEqual(await landed)
  expect(() => waitFor({ ...step }, "saved")).toThrow("Pass waitFor the send itself")
  app.stop()
})

it("follows a send however many came before it in the same run", async () => {
  const lamp = f.machine("off", {
    off: { flip: "on" },
    on: { flip: "off", rest: f.after(10, "spent") },
    spent: {},
  })
  const clock = virtualClock()
  const app = f.actor(lamp, { clock, maxSteps: 2 })
  const steps = Array.from({ length: 7 }, () => app.view.send.flip!())
  const last = waitFor(steps[6]!, "spent")
  // A long run lets go of its past instead of keeping every step alive.
  expect(() => waitFor(steps[0]!, "spent")).toThrow("Call waitFor right after its send")
  clock.advance(10)
  expect(await last).toEqual({ status: "done", state: "spent" })
  app.stop()
})

it("cannot take an event after the actor stops", () => {
  const app = f.actor(poll, { initial: "waiting", tasks: { read: async () => {} } })
  expect(app.can("again")).toBe(true)
  app.stop()
  expect(app.can("again")).toBe(false)
  expect(app.attempt("again")).toEqual({ status: "stale" })
})

it.each(["shut", "ready"] as const)("matches a shared task started from %s", async (initial) => {
  const page = f.machine("shut", {
    shut: { open: "ready" },
    ready: {
      touch: f.stay(() => {}),
      read: f.task(f.data<number>, { done: f.stay(() => {}), fail: "shut" }),
    },
  })
  let reads = 0
  const app = f.actor(page, { initial, tasks: { read: async () => ++reads } })
  const { view } = app
  const first = view.is("shut") ? view.send.open() : view.send.touch()
  const original = await first.tasks.read
  const shared = await app.view.send.touch!().tasks.read
  expect(original).toEqual({ status: "done", value: 1 })
  expect(shared).toBe(original)
  expect(shared.match({ done: ({ value }) => value, otherwise: () => 0 })).toBe(1)
  app.stop()
})

it("delivers a message whose type is known only at run time", () => {
  const door = f.machine("shut", {
    shut: { open: "ajar", knock: f.to("shut") },
    ajar: f.on(f.data<string>, { close: "shut" }),
  })
  const app = f.actor(door)
  const sim = simulate(door)
  const inbox: f.EventOf<typeof door>[] = [
    { type: "knock" },
    { type: "open", data: "wide" },
    { type: "knock" },
  ]
  const answers = inbox.map((message) => {
    const able = app.can(message)
    sim.send(message)
    return [able, app.attempt(message).status]
  })
  expect(answers).toEqual([
    [true, "accepted"],
    [true, "accepted"],
    [false, "ignored"],
  ])
  expect(app.get()).toEqual({ state: "ajar", data: "wide" })
  expect(sim.get()).toEqual(app.get())
})

it("gives one promise for all outcomes, however often it is read", async () => {
  const app = f.actor(poll, { initial: "waiting", tasks: { read: async () => {} } })
  const step = app.view.send.again!()
  expect(step.settled).toBe(step.settled)
  expect(await step.settled).toEqual({ read: { status: "done" } })
})

it("the results of a send and of its tasks are strictly equal to plain records", async () => {
  const model = f.machine("idle", {
    idle: { load: "busy" },
    busy: { read: f.task({ done: "idle", fail: "idle" }) },
  })
  const app = f.actor(model, { tasks: { read: async () => {} } })
  const { send } = app.view
  const step = "load" in send ? send.load() : undefined
  const outcome = await step!.tasks.read
  const late = "load" in send ? send.load() : undefined
  for (const equal of [
    (actual: unknown, expected: unknown) => expect(actual).toStrictEqual(expected),
    assert.deepStrictEqual,
  ]) {
    equal(step, { status: "accepted", kind: "enter", state: "busy", outputs: [] })
    equal(outcome, { status: "done", value: undefined })
    equal(late, { status: "stale" })
  }
  expect(Object.keys(step!)).toEqual(["status", "kind", "state", "outputs"])
  app.stop()
})

it("keeps following a task that runs when a later send exceeds the step limit", async () => {
  const save = Promise.withResolvers<number>()
  const form = f.machine("draft", {
    draft: { submit: "saving" },
    saving: { bump: f.stay(), save: f.task(f.data<number>, { done: "saved", fail: "draft" }) },
    saved: {},
  })
  const app = f.actor(form, { tasks: { save: () => save.promise }, maxSteps: 8 })
  const step = app.view.send.submit!()
  const leave = app.subscribe(() => app.attempt("bump"))
  expect(() => app.attempt("bump")).toThrow("exceeded 8 synchronous steps")
  leave()
  save.resolve(7)
  expect(await step.tasks.save).toEqual({ status: "done", value: 7 })
  expect(app.get()).toEqual({ state: "saved", data: 7 })
})

it("follows a task whose name another state gives to a timer", async () => {
  const trip = f.machine("home", {
    home: {
      go: [f.to("waiting", (_, now: boolean) => (now ? f.skip : undefined)), "driving"],
    },
    waiting: { ride: f.after(1_000, "home") },
    driving: { ride: f.task({ done: "home", fail: "home" }) },
  })
  const app = f.actor(trip, { tasks: { ride: async () => {} }, clock: virtualClock() })
  expect(await app.view.send.go!(true).tasks.ride).toEqual({ status: "done", value: undefined })
  expect(await app.view.send.go!(false).tasks.ride).toEqual({ status: "skipped" })
  app.stop()
})

it("cancels a task that the step limit kept from starting, beside a child", async () => {
  const lamp = f.machine("off", { off: { flip: "on" }, on: {} })
  const form = f.machine("draft", {
    draft: { check: f.stay(), submit: "saving" },
    saving: { bump: f.stay(), save: f.task({ done: "draft", fail: "draft" }), lamp: child(lamp) },
  })
  const app = f.actor(form, { tasks: { save: async () => {} }, maxSteps: 8 })
  const saves: Promise<unknown>[] = []
  const leave = app.subscribe(() => {
    const { view } = app
    if (view.is("draft")) saves.push(view.send.submit().tasks.save)
    else app.attempt("bump")
  })
  expect(() => app.attempt("check")).toThrow("exceeded 8 synchronous steps")
  leave()
  expect(await Promise.all(saves)).toEqual([{ status: "cancelled" }])
  app.stop()
})
