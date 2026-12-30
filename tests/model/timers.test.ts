import { expect, test } from "vitest"

import { deadline, debounce } from "../../src/activities.js"
import * as f from "../../src/index.js"
import { virtualClock } from "../../src/verify.js"
import {
  actions,
  allowed,
  answer,
  first,
  step,
  type Action,
  type Entry,
  type Event,
  type World,
} from "./timers.js"
import { flush, walk } from "./walk.js"

type Data = { n: 0 | 1; at: number }
const machine = f.machine("idle", {
  idle: { open: f.to("open", (_, at: number): Data => ({ n: 0, at })) },
  closed: { open: f.to("open", (_, at: number): Data => ({ n: 0, at })) },
  open: f.on(f.data<Data>, {
    open: f.to("open", (_, at: number): Data => ({ n: 0, at })),
    edit: f.stay(({ n, at }): Data => ({ n: n === 0 ? 1 : 0, at })),
    touch: f.stay((data) => data),
    extend: f.stay(({ n }, at: number): Data => ({ n, at })),
    close: "idle",
    blink: f.after(2, { key: ({ n }) => n, next: f.stay((data: Data) => data) }),
    quiet: debounce(2, "idle"),
    limit: deadline(({ at }) => at, "closed"),
    load: f.task(f.data<void>, { key: () => 0, done: f.stay((data: Data) => data), fail: "idle" }),
  }),
})

class Rig {
  private readonly clock = virtualClock()
  private calls: { readonly signal: AbortSignal; readonly settle: (ok: boolean) => void }[] = []
  private log: Entry[] = []
  private cause: Entry["by"] = "caller"
  private echo: Event | undefined
  private echoed = false
  private readonly app = f.actor(machine, {
    run: "observed",
    clock: this.clock,
    onError: () => {},
    tasks: {
      load: (_, { signal }) =>
        new Promise<void>((resolve, reject) => {
          this.calls.push({ signal, settle: (ok) => (ok ? resolve() : reject(new Error("down"))) })
        }),
    },
  })
  private leave = this.subscribe()

  private subscribe() {
    return this.app.subscribe((now) => {
      const by = this.echoed ? "subscriber" : this.cause
      this.log.push({ by, state: now.state, n: now.state === "open" ? now.data.n : 0 })
      const event = this.echo
      this.echo = undefined
      // The next commit comes from this send, unless the state ignores it.
      this.echoed = !!event && this.app.can({ type: event, data: 0 } as never)
      if (event) this.send(event)
    })
  }
  private send(event: Event) {
    const dated = event === "open" || event === "extend"
    return this.app.attempt({
      type: event,
      ...(dated && { data: this.clock.now + 3 }),
    } as never).status
  }
  private act(action: Action) {
    switch (action.type) {
      case "send":
        this.cause = "caller"
        return this.send(action.event)
      case "advance":
        this.cause = "clock"
        this.clock.advance(action.ms)
        return
      case "reply":
        this.cause = "service"
        return this.call(false)!.settle(action.ok)
      case "late":
        this.cause = "service"
        return this.call(true)!.settle(true)
      case "echo":
        this.echo = action.event
        return
      case "pause":
        this.leave()
        this.echo = undefined
        return
      case "resume":
        this.leave = this.subscribe()
        return
      case "stop":
        this.app.stop()
        this.echo = undefined
    }
  }
  /** Take the last call out, among those that were aborted or among the others. */
  private call(aborted: boolean) {
    const index = this.calls.findLastIndex(({ signal }) => signal.aborted === aborted)
    return this.calls.splice(index, 1)[0]
  }
  async take(action: Action) {
    this.log = []
    const status = this.act(action)
    if (action.type === "reply" || action.type === "late") await flush()
    const last = this.calls.findLast(({ signal }) => signal.aborted)
    this.calls = this.calls.filter((call) => !call.signal.aborted || call === last)
    const now = this.app.get()
    return {
      status,
      log: this.log,
      state: now.state,
      n: now.state === "open" ? now.data.n : 0,
      timers: this.clock.pending,
      next: this.clock.next === undefined ? undefined : this.clock.next - this.clock.now,
      live: this.calls.filter(({ signal }) => !signal.aborted).length,
      late: last !== undefined,
      echo: this.echo ?? "none",
    }
  }
}

function wanted(from: World, action: Action) {
  const { world, log } = step(from, action)
  const { state, n, clock, load, late, echo } = world
  return {
    status: action.type === "send" ? answer(from, action.event) : undefined,
    log,
    state,
    n,
    timers: clock.length,
    next: clock.length > 0 ? Math.min(...clock.map(({ left }) => left)) : undefined,
    live: load === "started" ? 1 : 0,
    late,
    echo,
  }
}

test("an actor takes every step of the model while its timers run", async () => {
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
  expect(situations).toBeGreaterThan(1_500)
}, 60_000)
