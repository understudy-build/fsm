import { expect, test } from "vitest"

import * as f from "../../src/index.js"
import { answer, first, step, type Action, type Event, type World } from "./scheduler.js"

// tla checks the rules on the model. This test takes every step of the model on a real actor, so the
// rules hold for the library too.

const load = (_n: number): Promise<void> => Promise.reject(new Error("The test replaces it"))
const machine = f.machine("idle", {
  idle: { start: f.to("busy", () => ({ n: 0 })) },
  busy: f.on(f.data<{ n: number }>, {
    start: f.to("busy", () => ({ n: 0 })),
    edit: f.stay(({ n }) => ({ n: 1 - n })),
    touch: f.stay(({ n }) => ({ n })),
    cancel: "idle",
    load: f.run(load, {
      input: "n",
      done: f.stay(({ n }) => ({ n })),
      fail: "idle",
    }),
  }),
})

type Sent = { status: string; tasks?: { load?: Promise<{ status: string }> } }
type Sends = Partial<Record<Event, () => Sent>>
/** Let replies cross the promises between a service and its actor. */
const flush = () => new Promise((resolve) => setImmediate(resolve))

class Rig {
  private readonly calls: {
    readonly n: number
    readonly signal: AbortSignal
    reply?: "ok" | "error"
    settle: (ok: boolean) => void
  }[] = []
  private readonly app = f.actor(machine, {
    run: "observed",
    tasks: {
      load: (n, { signal }) =>
        new Promise<void>((resolve, reject) => {
          this.calls.push({
            n,
            signal,
            settle: (ok) => (ok ? resolve() : reject(new Error("down"))),
          })
        }),
    },
  })
  private view: { readonly send: unknown } | undefined
  private echo: Event | undefined
  private promise: Promise<{ status: string }> | undefined
  /** How the followed promise ended, which shows a turn after its reason. */
  outcome = "none"
  private leave: (() => void) | undefined = this.subscribe()

  private subscribe() {
    return this.app.subscribe(() => {
      const event = this.echo
      this.echo = undefined
      if (event) this.send(event)
    })
  }
  private send(event: Event): Sent {
    return this.app.attempt({ type: event } as { type: "start" })
  }
  take(action: Action) {
    switch (action.type) {
      case "send": {
        const sent = (this.app.view.send as Sends)[action.event]?.() ?? this.send(action.event)
        if (action.follow && sent.status === "accepted" && !this.promise) {
          this.promise = sent.tasks?.load
          if (this.promise) this.outcome = "pending"
          void this.promise?.then(({ status }) => (this.outcome = status))
        }
        return sent.status
      }
      case "sendOld":
        return (this.view!.send as Sends)[action.event]?.().status
      case "reply": {
        const call = this.calls[action.call]!
        call.reply = action.ok ? "ok" : "error"
        return call.settle(action.ok)
      }
      case "turn":
        this.calls.splice(0, Infinity, ...this.calls.filter(({ reply }) => !reply))
        return
      case "echo":
        this.echo = action.event
        return
      case "keepView":
        this.view = this.app.view
        return
      case "pause":
        this.leave!()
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
  /** The situation of the actor, in the words of the model. */
  look() {
    const { state, data } = this.app.get() as { state: string; data?: { n: number } }
    return {
      state,
      n: data?.n ?? 0,
      calls: this.calls.map(({ n, signal, reply }) => ({
        n: signal.aborted ? "aborted" : n,
        reply: reply ?? "none",
      })),
      echo: this.echo ?? "none",
    }
  }
}

/** tla allows one more. Here it would triple the steps and only repeat the second. */
const limit = 2
const events: readonly Event[] = ["start", "edit", "touch", "cancel"]
const actions: readonly Action[] = [
  ...events.flatMap((event): Action[] => [
    { type: "send", event, follow: false },
    { type: "send", event, follow: true },
    { type: "sendOld", event },
    { type: "echo", event },
  ]),
  ...Array.from({ length: limit }, (_, call): Action[] => [
    { type: "reply", call, ok: true },
    { type: "reply", call, ok: false },
  ]).flat(),
  { type: "turn" },
  { type: "keepView" },
  { type: "pause" },
  { type: "resume" },
  { type: "stop" },
]

type Step = { readonly action: Action; readonly to: Situation }
type Situation = {
  readonly world: World
  /** The shortest way here. */
  readonly way: readonly Step[]
  /** The steps out of here that no actor has taken. */
  readonly untried: Step[]
}
/** Every situation of the model, the nearest first. */
function explore(): Situation[] {
  const found = new Map<string, Situation>()
  const visit = (world: World, way: () => readonly Step[]) => {
    const key = JSON.stringify(world)
    const known = found.get(key)
    if (known) return known
    const situation: Situation = { world, way: way(), untried: [] }
    found.set(key, situation)
    return situation
  }
  visit(first, () => [])
  // A map also visits what is added during the loop.
  for (const { world, way, untried } of found.values())
    for (const action of actions) {
      const next = step(world, action)
      const sends = action.type === "send" || (action.type === "sendOld" && world.view !== "none")
      if (next.calls.length > limit || (next === world && !sends)) continue
      const taken: { action: Action; to?: Situation } = { action }
      taken.to = visit(next, () => [...way, taken as Step])
      untried.push(taken as Step)
    }
  return [...found.values()]
}

/** Take a step on both sides, and compare them. */
function compare(rig: Rig, { world }: Situation, { action, to }: Step) {
  const status = rig.take(action)
  const { state, n, calls, echo, promise } = to.world
  const wanted = {
    // A view has no function for an event that its state ignores.
    status:
      status && (action.type === "send" || action.type === "sendOld")
        ? answer(world, action)
        : undefined,
    state,
    n,
    calls,
    echo,
    ...(action.type === "turn" && { promise }),
  }
  const seen = {
    status,
    ...rig.look(),
    ...(action.type === "turn" && { promise: rig.outcome }),
  }
  // A deep comparison of every step would take minutes.
  if (JSON.stringify(seen) !== JSON.stringify(wanted))
    expect(seen, JSON.stringify({ from: world, action })).toEqual(wanted)
}

test("an actor takes every step of the model", async () => {
  const situations = explore()
  expect(situations.length).toBeGreaterThan(4_000)
  for (const { way, untried } of situations)
    while (untried.length > 0) {
      const rig = new Rig()
      const path = [...way]
      let at = situations[0]!
      for (
        let next = path.shift() ?? at.untried.pop();
        next;
        next = path.shift() ?? at.untried.pop()
      ) {
        // Promises run in a turn only, so a reply waits until the turn that delivers it.
        if (next.action.type === "turn") await flush()
        compare(rig, at, next)
        at = next.to
      }
    }
}, 60_000)
