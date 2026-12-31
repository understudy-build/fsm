import { expect, it, vi } from "vitest"

import { playback, type Video } from "../examples/playback.js"
import { call } from "../src/activities.js"
import { child, group, parallel } from "../src/compose.js"
import * as f from "../src/index.js"
import * as persist from "../src/persist.js"
import { when } from "../src/workflow.js"

/** A thing that records each use and settles only when the test says so. */
function device(name = "one") {
  const uses: ({
    input: unknown
    runId: string
    signal: AbortSignal
  } & PromiseWithResolvers<string>)[] = []
  return {
    name,
    uses,
    use(input: unknown, { runId, signal }: { runId: string; signal: AbortSignal }) {
      const reply = Promise.withResolvers<string>()
      uses.push({ input, runId, signal, ...reply })
      return reply.promise
    },
  }
}
type Device = ReturnType<typeof device>
const tool = f.resource("tool", f.data<Device>)
const scoped = ({ signal }: { signal: AbortSignal }) => ({ signal, runId: "" })
const act = f.resourceCall(tool)((tool, scope) => tool.use(scope.input, scope), {
  input: f.data<string>,
})
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

const faults = f.data<{ readonly fault: f.Fault }>
const upload = (onLoss?: "fail" | "restart") =>
  f.machine("idle", {
    idle: { save: f.to("saving", (_, file: string) => file) },
    saving: f.on(f.data<string>, {
      cancel: "idle",
      send: f.resourceRun(tool)((tool, scope) => tool.use(scope.input, scope), {
        ...(onLoss && { onLoss }),
        done: f.to("saved", (_, receipt) => receipt),
        fail: f.to("failed", (_, fault) => ({ fault })),
      }),
    }),
    saved: f.data<string>,
    failed: faults,
  })

it("runs a request once the resource arrives, and tells a refusal from a loss", async () => {
  const tools = f.slot<Device>()
  const app = f.actor(upload(), { resources: { tool: tools } })
  app.attempt("save", "a")
  const one = device()
  const detach = tools.attach(one)
  expect(one.uses.map(({ input }) => input)).toEqual(["a"])
  one.uses[0]!.reject("full")
  await tick()
  expect(app.get()).toMatchObject({ data: { fault: { kind: "failed", cause: "full" } } })
  const lost = f.actor(upload(), { resources: { tool: tools } })
  lost.attempt("save", "b")
  detach()
  expect(one.uses[1]!.signal.aborted).toBe(true)
  expect(lost.get()).toMatchObject({ data: { fault: { kind: "lost" } } })
  one.uses[1]!.resolve("late")
  await tick()
  expect(lost.get().state).toBe("failed")
})

it("repeats a request that asks for it, under the same run ID", async () => {
  const [one, two] = [device("one"), device("two")]
  const tools = f.slot(one)
  const app = f.actor(upload("restart"), { resources: { tool: tools } })
  app.attempt("save", "a")
  tools.attach(two)
  one.uses[0]!.resolve("from one")
  await tick()
  expect(app.get().state).toBe("saving")
  expect(two.uses[0]!.runId).toBe(one.uses[0]!.runId)
  two.uses[0]!.resolve("from two")
  await tick()
  expect(app.get()).toMatchObject({ state: "saved", data: "from two" })
})

it("starts nothing for a state that ended before the resource came", () => {
  const tools = f.slot<Device>()
  const app = f.actor(upload(), { resources: { tool: tools } })
  app.attempt("save", "a")
  app.attempt("cancel")
  const one = device()
  tools.attach(one)
  expect(one.uses).toEqual([])
})

it("keeps work that a group shares while its pages change, and ends it with the group", async () => {
  const pages = f.machine("list", {
    pages: group(
      { list: { open: "detail" }, detail: { back: "list", close: "done" } },
      {
        follow: f.resourceWatch(tool)((tool, scope) => void tool.use("follow", scoped(scope)), {}),
        ping: f.stay((_, text: string) => f.start({ beat: text }, undefined)),
        beat: act,
      },
    ),
    done: {},
  })
  const one = device()
  const app = f.actor(pages, { resources: { tool: f.slot(one) } })
  app.attempt("ping", "hi")
  app.attempt("open")
  expect(one.uses.map(({ input, signal }) => [input, signal.aborted])).toEqual([
    ["follow", false],
    ["hi", false],
  ])
  app.attempt("close")
  expect(one.uses.map(({ signal }) => signal.aborted)).toEqual([true, true])
})

it("lets the latest call win, and keeps calls with different keys apart", async () => {
  const machine = f.machine(
    { state: "on", data: [] },
    {
      on: f.on(f.data<readonly string[]>, {
        go: f.stay((log, text: string) => f.start({ act: text }, log)),
        act: f.resourceCall(tool)((tool, scope) => tool.use(scope.input, scope), {
          input: f.data<string>,
          key: (text) => text[0],
          done: f.stay((log, value) => [...log, value]),
        }),
      }),
    },
  )
  const one = device()
  const app = f.actor(machine, { resources: { tool: f.slot(one) } })
  for (const text of ["a1", "b1", "a2"]) app.attempt("go", text)
  expect(one.uses.map(({ signal }) => signal.aborted)).toEqual([true, false, false])
  for (const use of one.uses) use.resolve(String(use.input))
  await tick()
  expect(app.get().data).toEqual(["b1", "a2"])
})

it("runs a call without a resource through the same rules", async () => {
  const onError = vi.fn()
  const machine = f.machine("on", {
    on: {
      copy: f.stay(() => f.start({ write: "text" }, undefined)),
      write: call(async (text: string) => {
        throw new Error("No " + text)
      }),
    },
  })
  const app = f.actor(machine, { onError })
  app.attempt("copy")
  await tick()
  expect(onError.mock.calls.map(([error]) => (error as Error).message)).toEqual(["No text"])
  expect(app.get().state).toBe("on")
})

it("reports a call that nothing can take when the machine has no answer to it", () => {
  const onError = vi.fn()
  const machine = f.machine("on", {
    on: {
      go: f.stay(() => f.start("act", undefined)),
      act: f.resourceCall(tool)((tool) => tool.name),
    },
  })
  const app = f.actor(machine, { onError, resources: { tool: f.slot<Device>() } })
  app.attempt("go")
  expect((onError.mock.calls[0]![0] as Error).message).toBe('Nothing lends "tool" to "act"')
})

it("does not lose a call that finished before the resource went", () => {
  const onError = vi.fn()
  const machine = f.machine(
    { state: "on", data: "" },
    {
      on: f.on(f.data<string>, {
        go: f.stay((name) => f.start("read", name)),
        read: f.resourceCall(tool)((tool) => tool.name, { done: f.stay((_, name) => name) }),
      }),
    },
  )
  const tools = f.slot<Device>()
  const detach = tools.attach(device("one"))
  const app = f.actor(machine, { onError, resources: { tool: tools } })
  app.attempt("go")
  detach()
  expect(app.get().data).toBe("one")
  expect(onError).not.toHaveBeenCalled()
})

it("starts a call from an automatic rule after the state changed", () => {
  const machine = f.machine(
    { state: "on", data: 0 },
    {
      on: f.on(f.data<number>, {
        add: f.stay((count) => count + 1),
        full: when(
          (count) => count === 2,
          f.to("off", () => f.start({ bell: "full" }, undefined)),
        ),
      }),
      off: { bell: act },
    },
  )
  const one = device()
  const app = f.actor(machine, { resources: { tool: f.slot(one) } })
  app.attempt("add")
  app.attempt("add")
  expect(one.uses.map(({ input }) => input)).toEqual(["full"])
})

it("resumes the work of a state and never repeats a call", () => {
  const machine = f.machine("on", {
    on: {
      go: f.stay(() => f.start({ act: "call" }, undefined)),
      act,
      hold: f.resourceRun(tool)((tool, scope) => tool.use("hold", scope), {
        done: f.to("off", () => undefined),
        fail: f.to("off", () => undefined),
      }),
    },
    off: {},
  })
  const codec = persist.tree(machine)
  const one = device()
  const app = f.actor(machine, { resources: { tool: f.slot(one) } })
  app.attempt("go")
  const saved = codec.save(app)
  if (saved.status !== "ok") throw new Error("Not saved")
  app.stop()
  const restored = codec.restore(saved.value)
  if (restored.status !== "ok") throw new Error("Not restored")
  const two = device()
  const next = f.actor(machine, { restore: restored.value, resources: { tool: f.slot(two) } })
  expect(two.uses.map(({ input, runId }) => [input, runId])).toEqual([["hold", one.uses[0]!.runId]])
  next.stop()
})

it("lends one supply to a parent, its child and each of its regions", () => {
  const listen = (name: string) =>
    f.resourceWatch(tool)((tool, scope) => void tool.use(name, scoped(scope)), {})
  const leaf = f.machine("on", { on: { hear: listen("child") } })
  const left = f.machine("on", { on: { left: listen("left") } })
  const right = f.machine("on", { on: { right: listen("right") } })
  const machine = f.machine("split", {
    split: parallel({ left, right })({ inner: child(leaf), parent: listen("parent"), end: "over" }),
    over: {},
  })
  const one = device()
  const tools = f.slot(one)
  const app = f.actor(machine, {
    resources: { tool: tools },
    children: {
      left: { resources: { tool: tools } },
      right: { resources: { tool: tools } },
      inner: { resources: { tool: tools } },
    },
  })
  const names = (of: Device) => of.uses.map(({ input }) => String(input)).toSorted()
  expect(names(one)).toEqual(["child", "left", "parent", "right"])
  const two = device()
  tools.attach(two)
  expect(one.uses.every(({ signal }) => signal.aborted)).toBe(true)
  expect(names(two)).toEqual(["child", "left", "parent", "right"])
  app.attempt("end")
  expect(two.uses.every(({ signal }) => signal.aborted)).toBe(true)
})

/** Only the element is fake: it settles `play()` when told to. */
function video() {
  const log: string[] = []
  const plays: PromiseWithResolvers<void>[] = []
  const element: Video = {
    currentTime: 0,
    pause: () => void log.push("pause"),
    play() {
      log.push("play")
      const play = Promise.withResolvers<void>()
      plays.push(play)
      return play.promise
    },
  }
  return { element, log, plays }
}

it("plays, seeks and pauses, and drops a play that the user paused first", async () => {
  const { element, log, plays } = video()
  const app = f.actor(playback, { resources: { video: f.slot(element) } })
  app.attempt("play")
  app.attempt("seek", 30)
  expect(element.currentTime).toBe(30)
  app.attempt("pause")
  plays[0]!.reject(new Error("AbortError"))
  await tick()
  expect(app.get()).toEqual({ state: "paused", data: { at: 30 } })
  app.attempt("play")
  plays[1]!.resolve()
  await tick()
  expect(app.get().state).toBe("playing")
  expect(log).toEqual(["play", "pause", "play"])
})
