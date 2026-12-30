import { expect, test } from "vitest"

import { child } from "../../src/compose.js"
import * as f from "../../src/index.js"
import {
  actions,
  allowed,
  answer,
  first,
  step,
  type Action,
  type Entry,
  type Name,
  type World,
} from "./children.js"
import { flush, walk } from "./walk.js"

const item = f.machine("loading", {
  loading: {
    go: f.to("loading"),
    end: "ended",
    load: f.task({ done: "ended", fail: "rest" }),
  },
  rest: { go: "loading", end: "ended" },
  ended: {},
})
type Data = { skip: boolean }
const enter = f.to("active", (): Data => ({ skip: false }))
const skip = f.to("active", (): Data => ({ skip: true }))
const machine = f.machine("idle", {
  idle: { open: enter, skip },
  active: f.on(f.data<Data>, {
    open: enter,
    skip,
    touch: f.stay((data) => data),
    close: "idle",
    first: child(item, { done: { ended: "idle" } }),
    second: child(item, { done: { ended: f.stay((data: Data) => data) } }),
  }),
})

type Handle = f.ActorOf<typeof item>
type Go = () => { status: string; tasks: { load: Promise<{ status: string }> } }
const names: readonly Name[] = ["first", "second"]

class Rig {
  private calls: {
    readonly name: Name
    readonly signal: AbortSignal
    readonly settle: (ok: boolean) => void
    reply: "none" | "ok" | "error"
  }[] = []
  private log: Entry[] = []
  private echo: "open" | "close" | undefined
  private promise = "none"
  private readonly handles: Partial<Record<Name, Handle>> = {}
  /** The last handle that its parent closed. */
  private closed: Handle | undefined
  private readonly app = f.actor(machine, {
    run: "observed",
    onError: () => {},
    children: {
      first: {
        initial: ({ skip: over }) => (over ? "ended" : "loading"),
        tasks: { load: (_, { signal }) => this.serve("first", signal) },
      },
      second: { tasks: { load: (_, { signal }) => this.serve("second", signal) } },
    },
  })
  private leave = this.subscribe()

  private subscribe() {
    return this.app.subscribe(({ state }) => this.log.push({ who: "parent", state }))
  }
  private serve(name: Name, signal: AbortSignal) {
    this.log.push({ who: name === "first" ? "call first" : "call second", state: "loading" })
    return new Promise<void>((resolve, reject) => {
      this.calls.push({
        name,
        signal,
        settle: (ok) => (ok ? resolve() : reject(new Error("down"))),
        reply: "none",
      })
    })
  }
  /** Subscribe to every child that started. Its subscribers never keep it running. */
  private meet() {
    for (const name of names) {
      const handle = this.app.children[name] as Handle | undefined
      const known = this.handles[name]
      if (handle === known) continue
      if (known) this.closed = known
      if (handle) this.handles[name] = handle
      else delete this.handles[name]
      handle?.subscribe(({ state }) => {
        this.log.push({ who: name, state })
        const event = this.echo
        this.echo = undefined
        if (event) this.app.attempt({ type: event })
      })
    }
  }
  private act(action: Action) {
    switch (action.type) {
      case "send":
        return this.app.attempt({ type: action.event }).status
      case "go": {
        const { status, tasks } = (this.handles[action.name]!.view.send as { go: Go }).go()
        if (action.name === "first" && this.promise === "none") {
          this.promise = "pending"
          void tasks.load.then((result) => (this.promise = result.status))
        }
        return status
      }
      case "end":
        return this.handles[action.name]!.attempt({ type: "end" }).status
      case "reply": {
        const call = this.calls.splice(action.call, 1)[0]!
        call.reply = action.ok ? "ok" : "error"
        this.calls.push(call)
        return call.settle(action.ok)
      }
      case "echo":
        this.echo = action.event
        return
      case "turn":
        this.calls = this.calls.filter(({ reply }) => reply === "none")
        return
      case "pause":
        return this.leave()
      case "resume":
        this.leave = this.subscribe()
        return
      case "stop":
        this.app.stop()
        this.echo = undefined
    }
  }
  begin(action: Action) {
    this.log = []
    return this.act(action)
  }
  look(status: string | void) {
    this.meet()
    const last = this.calls.findLast(({ signal }) => signal.aborted)
    this.calls = this.calls.filter((call) => !call.signal.aborted || call === last)
    return {
      status,
      log: this.log,
      state: this.app.get().state,
      first: this.handles.first?.get().state,
      second: this.handles.second?.get().state,
      closed: this.closed?.attempt({ type: "go" }).status ?? "stale",
      calls: this.calls.map(({ name, signal, reply }) => ({
        name,
        aborted: signal.aborted,
        reply,
      })),
      echo: this.echo ?? "none",
    }
  }
  /** What the promise says. Only a turn can tell. */
  hear() {
    const said = this.promise
    if (said !== "pending") this.promise = "none"
    return said === "pending" ? "none" : said
  }
}

/** A child that ended has closed, so its parent has no handle for it. */
const open = (place: World["first"]) => (place === "none" || place === "ended" ? undefined : place)
function wanted(from: World, action: Action) {
  const { world, log } = step(from, action)
  const sends = action.type === "send" || action.type === "go" || action.type === "end"
  return {
    status: sends ? answer(from, action) : undefined,
    log,
    state: world.state,
    first: open(world.first),
    second: open(world.second),
    closed: "stale",
    calls: world.calls,
    echo: world.echo,
  }
}

test("an actor takes every step of the model while its children run", async () => {
  const situations = await walk<World, Action>({
    first,
    actions,
    next: (world, action) => (allowed(world, action) ? step(world, action).world : undefined),
    actor: () => {
      const rig = new Rig()
      return (from, action) => {
        const expected = wanted(from, action)
        const status = rig.begin(action)
        if (action.type !== "turn") return { seen: rig.look(status), wanted: expected }
        return flush().then(() => ({
          seen: { ...rig.look(status), outcome: rig.hear() },
          wanted: { ...expected, outcome: step(from, action).outcome },
        }))
      }
    },
  })
  expect(situations).toBeGreaterThan(2_500)
}, 60_000)
