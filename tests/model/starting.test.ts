import { expect, test } from "vitest"

import * as f from "../../src/index.js"
import {
  actions,
  allowed,
  answer,
  first,
  step,
  type Action,
  type Deed,
  type Entry,
  type Event,
  type Name,
  type World,
} from "./starting.js"
import { flush, walk } from "./walk.js"

type Data = { n: 0 | 1 }
const keep = f.stay((data: Data) => data)
const machine = f.machine("idle", {
  idle: { start: f.to("busy", (): Data => ({ n: 0 })) },
  busy: f.on(f.data<Data>, {
    start: f.to("busy", (): Data => ({ n: 0 })),
    edit: f.stay(({ n }): Data => ({ n: n === 0 ? 1 : 0 })),
    touch: f.stay(({ n }) => ({ n })),
    cancel: "idle",
    first: f.task(f.data<void>, { key: () => 0, done: keep, fail: "idle" }),
    second: f.task(f.data<void>, { input: "n", done: keep, fail: "idle" }),
  }),
})

type Sends = Partial<
  Record<Event, () => { status: string; tasks: { second?: Promise<{ status: string }> } }>
>

class Rig {
  private calls: {
    readonly name: Name
    readonly n: 0 | 1
    readonly signal: AbortSignal
    readonly settle: (ok: boolean) => void
  }[] = []
  private plan: { by: Name; does: Deed } | undefined
  /** What a send inside a service returned. */
  private nested = "queued"
  private log: Entry[] = []
  private promise = "none"
  private outcome = "none"
  private readonly app = f.actor(machine, {
    run: "observed",
    onError: () => {},
    tasks: {
      first: ({ n }, { signal }) => this.serve("first", n, signal),
      second: (n, { signal }) => this.serve("second", n, signal),
    },
  })
  private leave: (() => void) | undefined = this.subscribe()

  private subscribe() {
    return this.app.subscribe((now) =>
      this.log.push({
        who: "actor",
        state: now.state,
        n: now.state === "busy" ? now.data.n : 0,
      }),
    )
  }
  private serve(name: Name, n: 0 | 1, signal: AbortSignal) {
    this.log.push({ who: name, state: "busy", n })
    const does = this.plan?.by === name ? this.plan.does : undefined
    if (does) this.plan = undefined
    if (does === "throw") throw new Error("down")
    return new Promise<void>((resolve, reject) => {
      this.calls.push({
        name,
        n,
        signal,
        settle: (ok) => (ok ? resolve() : reject(new Error("down"))),
      })
      if (does === "pause") this.pause()
      else if (does === "stop") this.app.stop()
      else if (does) this.nested = this.app.attempt({ type: does } as { type: "start" }).status
    })
  }
  private pause() {
    this.leave!()
    this.leave = undefined
  }
  private act(action: Action) {
    switch (action.type) {
      case "send": {
        const send = (this.app.view.send as Sends)[action.event]
        if (!send) return this.app.attempt({ type: action.event } as { type: "start" }).status
        const { status, tasks } = send()
        if (action.follow && status === "accepted" && this.promise === "none" && tasks.second) {
          this.promise = "pending"
          void tasks.second.then((result) => {
            this.promise = "none"
            this.outcome = result.status
          })
        }
        return status
      }
      case "reply":
        return this.calls.splice(action.call, 1)[0]!.settle(action.ok)
      case "plan":
        this.plan = { by: action.by, does: action.does }
        return
      case "pause":
        return this.pause()
      case "resume":
        this.leave = this.subscribe()
        return
      case "stop":
        this.app.stop()
        this.plan = undefined
    }
  }
  async take(action: Action) {
    this.log = []
    this.outcome = "none"
    const status = this.act(action)
    if (action.type === "reply" || this.promise === "pending") await flush()
    const last = this.calls.findLast(({ signal }) => signal.aborted)
    this.calls = this.calls.filter((call) => !call.signal.aborted || call === last)
    const now = this.app.get()
    return {
      status,
      nested: this.nested,
      log: this.log,
      outcome: this.outcome,
      state: now.state,
      n: now.state === "busy" ? now.data.n : 0,
      calls: this.calls.map(({ name, n, signal }) => ({ name, n: signal.aborted ? "aborted" : n })),
      promise: this.promise,
      by: this.plan?.by ?? "nobody",
      does: this.plan?.does ?? "nothing",
    }
  }
}

function wanted(from: World, action: Action) {
  const { world, log, outcome } = step(from, action)
  const { state, n, calls, promise, by, does } = world
  const status = action.type === "send" ? answer(from, action.event) : undefined
  return { status, nested: "queued", log, outcome, state, n, calls, promise, by, does }
}

test("an actor takes every step of the model while its services send", async () => {
  const situations = await walk<World, Action>({
    first,
    actions,
    next: (world, action) => (allowed(world, action) ? step(world, action).world : undefined),
    actor: () => {
      const rig = new Rig()
      return async (from, action) => ({
        seen: await rig.take(action),
        wanted: wanted(from, action),
      })
    },
  })
  console.log("starting", situations)
  expect(situations).toBeGreaterThan(1_000)
}, 60_000)
