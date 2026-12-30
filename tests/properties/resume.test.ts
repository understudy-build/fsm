import * as fc from "fast-check"
import { it } from "vitest"

import { position } from "../../src/compose.js"
import * as f from "../../src/index.js"
import * as persist from "../../src/persist.js"
import { virtualClock } from "../../src/verify.js"
import { limit, runs } from "./budget.js"
import { build, events, services, specs, type Model, type Release, type Spec } from "./resume.js"
import { flush } from "./rig.js"
import { same } from "./same.js"
import { swarm } from "./swarm.js"

// Two actors take the same steps on the same machine. The first one never stops. The second one is
// saved and restored between the steps, or takes a step as a pure position. Nobody may be able to
// tell them apart by their states, their saves or the calls of their tasks.

type Step =
  | { kind: "advance"; ms: number }
  | { kind: "restore" }
  | { kind: "pure"; event: string }
  | { kind: "send"; event: string; at: number }
  | { kind: "reply"; at: number }
  | { kind: "release"; pure: boolean }

const kind = <K extends string>(name: K) => fc.constant(name)
const event = fc.constantFrom(...events, "back")
const steps: readonly fc.WeightedArbitrary<Step>[] = [
  { weight: 1, arbitrary: fc.record({ kind: kind("advance"), ms: fc.nat(8) }) },
  { weight: 2, arbitrary: fc.record({ kind: kind("reply"), at: fc.nat(5) }) },
  { weight: 1, arbitrary: fc.record({ kind: kind("send"), event, at: fc.nat(2) }) },
]
const restarts: readonly fc.WeightedArbitrary<Step>[] = [
  { weight: 1, arbitrary: fc.record({ kind: kind("restore") }) },
  { weight: 2, arbitrary: fc.record({ kind: kind("pure"), event }) },
]
const release = {
  weight: 2,
  arbitrary: fc.record({ kind: kind("release"), pure: fc.boolean() }),
}

const cases = ({ debounced }: { debounced: boolean }) =>
  fc.record({
    spec: specs({ debounced }),
    // Every mix restarts, or it would compare two actors that never stopped.
    steps: swarm(debounced ? steps : [...steps, release], (step) =>
      fc.array(fc.oneof(...restarts, { weight: 5, arbitrary: step }), {
        maxLength: 30,
        size: "max",
      }),
    ),
  })

type App = {
  get(): f.Snapshot
  attempt(event: string): unknown
  stop(): void
  children: Record<string, App | undefined>
}
type Call = { path: string; input: unknown; runId: string; signal: AbortSignal; reply(): void }
type Entry = { name: string; due?: number }

/** One of the two actors, in the process that runs it now. */
class Line {
  readonly clock = virtualClock()
  readonly errors: unknown[] = []
  private readonly codec
  private readonly labels = new Map<string, number>()
  private calls: Call[] = []
  private app: App

  constructor(
    private readonly spec: Spec,
    private readonly model: Model,
  ) {
    this.codec = persist.tree(model as never)
    this.app = this.actor()
  }
  private actor(restore?: unknown) {
    const { clock, model, spec } = this
    const hear =
      (path: string) =>
      (input: unknown, { runId, signal }: Call) =>
        new Promise<void>((resolve) => {
          const reply = () => {
            this.calls = this.calls.filter((other) => other !== call)
            resolve()
          }
          // Without a declared input, a task reads the current data, which a restart can find changed.
          const call = { path, input: typeof input === "number" && input, runId, signal, reply }
          this.calls.push(call)
        })
    const onError = (cause: unknown) => this.errors.push(cause)
    return f.actor(
      model as never,
      { clock, onError, ...services(spec, hear), restore } as never,
    ) as unknown as App
  }

  save() {
    return value(this.codec.save(this.app as never))
  }
  private restart(text: string) {
    const restored = value(this.codec.restore(text))
    this.app.stop()
    this.calls = []
    this.app = this.actor(restored)
  }
  /** Restore a save. The clock stands still between the two actors. */
  move() {
    this.restart(this.save())
  }
  /** Stand on a position without an actor, take a step if there is one, and go on from there. */
  place(event?: string) {
    const restore = value(this.codec.restore(this.save()))
    const placed = position(this.model as never, { restore } as never) as unknown as {
      next: Record<string, (() => { status: string; position: never }) | undefined>
    }
    const step = event === undefined ? undefined : placed.next[event]?.()
    this.restart(
      value(this.codec.save(step?.status === "accepted" ? step.position : (placed as never))),
    )
  }

  /** Every open actor of the tree, the root first. */
  open(app = this.app): App[] {
    return [app, ...Object.values(app.children).flatMap((found) => (found ? this.open(found) : []))]
  }
  /** The paths of the tasks that wait for a reply. A restart can start them in another order. */
  waiting() {
    return this.running().map(({ path }) => path)
  }
  private running() {
    return this.calls.filter(({ signal }) => !signal.aborted)
  }
  reply(path: string) {
    this.running()
      .find((call) => call.path === path)!
      .reply()
  }

  /** All that anyone can see. A run ID counts by the place where it came up first. */
  seen() {
    const { labels } = this
    const label = (id: string) => labels.get(id) ?? labels.set(id, labels.size).get(id)
    return {
      save: JSON.parse(this.save(), (key, found) =>
        key === "id" ? label(found) : key === "work" && Array.isArray(found) ? order(found) : found,
      ) as unknown,
      calls: this.running()
        .map(({ path, input, runId }) => [path, input, label(runId)].join())
        .sort(),
    }
  }
}
function value<T>(result: { status: string; value?: T }) {
  if (result.status !== "ok") throw new Error(JSON.stringify(result))
  return result.value!
}
/** Only the order of running timers decides anything. */
function order(work: readonly Entry[]) {
  const timers = work.filter(({ due }) => due !== undefined)
  const rest = work.filter(({ due }) => due === undefined)
  return [...timers, ...rest.sort((a, b) => (a.name < b.name ? -1 : 1))]
}

it(
  "a restored actor does what it would have done without a restart",
  async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          { weight: 7, arbitrary: cases({ debounced: false }) },
          { weight: 3, arbitrary: cases({ debounced: true }) },
        ),
        async ({ spec, steps }) => {
          const release: Release = { on: false }
          const model = build(spec, release)
          const [steady, moving] = [new Line(spec, model), new Line(spec, model)]
          const lines = [steady, moving]
          function check() {
            same(moving.seen(), steady.seen())
            same(
              lines.flatMap(({ errors }) => errors),
              [],
            )
          }
          check()
          for (const step of steps) {
            switch (step.kind) {
              case "advance":
                for (const { clock } of lines) clock.advance(step.ms)
                break
              case "restore":
                moving.move()
                break
              case "pure":
                steady.open()[0]!.attempt(step.event)
                moving.place(step.event)
                break
              case "send":
                for (const line of lines) line.open()[step.at]?.attempt(step.event)
                break
              case "reply": {
                const waiting = steady.waiting()
                const path = waiting[step.at % waiting.length]
                if (path === undefined) continue
                for (const line of lines) line.reply(path)
                await flush()
                break
              }
              case "release":
                release.on = true
                for (const app of steady.open()) app.attempt("tick")
                if (step.pure) moving.place()
                else moving.move()
                release.on = false
            }
            check()
          }
          for (const line of lines) line.open()[0]!.stop()
        },
      ),
      runs(700),
    )
  },
  limit,
)
