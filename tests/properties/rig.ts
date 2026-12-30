import * as fc from "fast-check"
import { expect } from "vitest"

import * as f from "../../src/index.js"
import { tree } from "../../src/persist.js"
import { virtualClock } from "../../src/verify.js"
import { same } from "./same.js"
import {
  build,
  events,
  isPair,
  pair,
  World,
  type Pair,
  type Settled,
  type Spec,
  type Tree,
} from "./work.js"

// A live actor next to the interpreter of its description. Every command reaches the actor first,
// so a command that throws leaves the interpreter where it was.

export type Command =
  | { kind: "send"; at: number; event: string }
  | { kind: "stale"; at: number; event: string }
  | { kind: "settle"; at: number; value: number | "error" }
  | { kind: "advance"; ms: number }
  | { kind: "pause" | "resume" | "restart" }

const at = fc.nat(5)
const kind = <K extends string>(name: K) => fc.constant(name)
const settle = (value: fc.Arbitrary<number | "error">) =>
  fc.record({ kind: kind("settle"), at, value })
/** What a run can leave out: one event, every failure, every pause and so on. */
export const commands: readonly fc.WeightedArbitrary<Command>[] = [
  ...events.map((event) => ({
    weight: 5,
    arbitrary: fc.record({ kind: kind("send"), at, event: fc.constant(event) }),
  })),
  { weight: 11, arbitrary: settle(fc.constantFrom(0, 1, 2)) },
  { weight: 4, arbitrary: settle(fc.constant("error")) },
  { weight: 9, arbitrary: fc.record({ kind: kind("advance"), ms: fc.constantFrom(5, 10, 25) }) },
  {
    weight: 3,
    arbitrary: fc.record({ kind: kind("stale"), at, event: fc.constantFrom(...events) }),
  },
  ...(["pause", "resume", "restart"] as const).map((name) => ({
    weight: 2,
    arbitrary: fc.record({ kind: kind(name) }),
  })),
]

type Any = f.ActorOf<ReturnType<typeof build>>
/** The name of a closed child stays, without a value. */
export type Handles = Record<string, Any | ReadonlyMap<string, Any> | undefined>
type Handle = Pick<Any, "get" | "attempt" | "view"> & { children: Handles }
type Work = {
  readonly path: string
  readonly input: { n: number }
  readonly signal: AbortSignal
  settle: (value: number | "error") => void
}

export const members = (children: Handles) =>
  Object.entries(children).flatMap(([name, found]) =>
    !found
      ? []
      : found instanceof Map
        ? [...found].map(([id, handle]) => [`${name}[${id}]/`, handle] as const)
        : [[`${name}/`, found as Any] as const],
  )
export function shape(handle: Pick<Handle, "get" | "children">): Tree {
  const { state, data } = handle.get()
  const children: Tree["children"] = {}
  for (const [name, found] of Object.entries(handle.children)) {
    if (!found) continue
    if (!(found instanceof Map)) children[name] = shape(found as unknown as Handle)
    else if (found.size) children[name] = [...found].map(([id, item]) => [id, shape(item)] as const)
  }
  return { state, data, children }
}
function open(handle: Handle, path = ""): Map<string, Handle> {
  const found = new Map([[path, handle]])
  for (const [name, item] of members(handle.children))
    for (const entry of open(item as unknown as Handle, path + name)) found.set(...entry)
  return found
}

/** The services of a tree. Every call waits until the test settles it. */
type Desk = {
  readonly calls: Work[]
  /** Every call, in order, with the number that it received. */
  readonly started: string[]
}
function services(spec: Spec | Pair, { path = "", ...desk }: Desk & { path?: string }): object {
  if (isPair(spec))
    return {
      children: {
        one: services(spec.one, { ...desk, path: "one/" }),
        two: services(spec.two, { ...desk, path: "two/" }),
      },
    }
  const { calls, started } = desk
  const all = [...Object.values(spec.rows), spec.common].flatMap(({ work }) => work)
  const tasks = all.flatMap((found) =>
    found.kind === "task"
      ? [
          [
            found.name,
            (input: { n: number }, { signal }: { signal: AbortSignal }) =>
              new Promise((resolve, reject) => {
                started.push(`${path}${found.name} ${input.n}`)
                calls.push({
                  path: path + found.name,
                  input,
                  signal,
                  settle: (value) =>
                    value === "error" ? reject(Error("down")) : resolve({ n: value }),
                })
              }),
          ],
        ]
      : [],
  )
  const children = all.flatMap((found) =>
    found.kind === "child"
      ? [[found.name, services(found.spec, { ...desk, path: `${path}${found.name}/` })]]
      : [],
  )
  return {
    ...(tasks.length && { tasks: Object.fromEntries(tasks) }),
    ...(children.length && { children: Object.fromEntries(children) }),
  }
}

export const settled = (value: number | "error"): Settled =>
  value === "error"
    ? { status: "failed", error: Error("down") }
    : { status: "done", value: { n: value } }
const flat = (path: string) => path.replaceAll(/\[\w\]/g, "")
/** Let replies cross the promises between a service and its actor. */
export const flush = () => new Promise((resolve) => setImmediate(resolve))

type Step = { status: string; tasks: Record<string, Promise<unknown>> }
type Sends = Record<string, () => Step>
type Live = Handle & Pick<Any, "subscribe" | "stop">

export class Rig {
  readonly clock = virtualClock()
  readonly world: World
  readonly calls: Work[] = []
  private readonly started: string[] = []
  private readonly follows: [Promise<unknown>, () => unknown][] = []
  private readonly model
  private app: Live
  private leave: (() => void) | undefined
  private before

  constructor(
    private readonly spec: Spec | Pair,
    private readonly options: { strike?: () => void; onError?: (cause: unknown) => void } = {},
  ) {
    this.model = isPair(spec) ? pair(spec, options.strike) : build(spec, options.strike)
    this.world = new World(spec)
    this.app = this.actor()
    this.leave = this.subscribe(this.app)
    this.before = this.views()
  }
  /** What a caller can hold on to: the view of each open actor, and the visit that it belongs to. */
  private views() {
    const visits = this.visits()
    return [...open(this.app)].map(([path, { view }]) => ({ path, view, visit: visits.get(path) }))
  }
  private visits() {
    return new Map([...this.world.root.open()].map(({ path, visit }) => [path, visit]))
  }
  private actor(restore?: object) {
    const { clock, calls, started, spec } = this
    return f.actor(
      this.model as never,
      {
        clock,
        run: "observed",
        onError: this.options.onError ?? (() => {}),
        ...services(spec, { calls, started }),
        ...(restore && { restore }),
      } as never,
    ) as unknown as Live
  }

  /** A subscription that throws cancels the work that it had started. */
  private subscribe(app: Live) {
    const { length } = this.started
    try {
      return app.subscribe(() => {})
    } catch (cause) {
      this.started.length = length
      throw cause
    }
  }

  /** The actor and the interpreter agree. */
  check() {
    const { app, calls, clock, started, world } = this
    same(shape(app), world.root.tree())
    const running = calls.filter(({ signal }) => !signal.aborted)
    same(
      running.map(({ path, input }) => `${path} ${input.n}`).sort(),
      [...world.pending.values()].map(({ path, n }) => `${flat(path)} ${n}`).sort(),
    )
    same(clock.next, world.next)
    same(started, world.started.map(flat))
  }

  async run(next: Command) {
    switch (next.kind) {
      case "send":
        return this.send(next)
      case "stale":
        return this.late(next)
      case "settle":
        return this.settle(next)
      case "advance":
        this.clock.advance(next.ms)
        return this.world.advance(next.ms)
      case "pause":
        if (!this.leave) return
        this.leave()
        this.leave = undefined
        return this.world.pause()
      case "resume":
        if (this.leave) return
        this.leave = this.subscribe(this.app)
        return this.world.resume()
      case "restart":
        return this.restart()
    }
  }
  private send({ at, event }: { at: number; event: string }) {
    const sessions = [...this.world.root.open()]
    const session = sessions[at % sessions.length]!
    const handle = open(this.app).get(session.path)!
    const send = (handle.view.send as unknown as Sends)[event]
    const step = send ? send() : handle.attempt(event)
    const { follows, ...outcome } = session.attempt(event)
    expect(step).toMatchObject(outcome)
    if (!send || outcome.status !== "accepted") return
    for (const [name, run] of follows!) {
      const promise = (step as Step).tasks[name]
      if (promise)
        this.follows.push([promise, () => (run === "skipped" ? { status: run } : run.outcome)])
    }
  }
  /** Send through a view from an earlier check. */
  private late({ at, event }: { at: number; event: string }) {
    const { path, view, visit } = this.before[at % this.before.length]!
    const send = (view.send as unknown as Sends)[event]
    if (send && visit !== this.visits().get(path)) expect(send().status).toBe("stale")
    this.before = this.views()
  }
  private async settle({ at, value }: { at: number; value: number | "error" }) {
    const pending = [...this.world.pending.values()]
    const found = pending[at % pending.length]
    if (!found) return
    const matches = ({ path, n }: { path: string; n: number }) =>
      flat(path) === flat(found.path) && n === found.n
    // Keyed siblings share a service, so only the order of their calls tells them apart.
    const call = this.calls.filter(
      ({ path, input: { n }, signal }) => matches({ path, n }) && !signal.aborted,
    )[pending.filter(matches).indexOf(found)]!
    this.calls.splice(this.calls.indexOf(call), 1)
    call.settle(value)
    await flush()
    found.settle(settled(value))
  }
  private restart() {
    const codec = tree(this.model as never)
    const saved = codec.save(this.app as never)
    // A codec returns what a callback throws.
    if (saved.status === "schemaError") throw saved.cause
    if (saved.status !== "ok") {
      // Children entered during a pause have not started, and a tree without them is refused.
      expect(this.leave).toBeUndefined()
      return
    }
    const restored = codec.restore(saved.value)
    if (restored.status === "schemaError") throw restored.cause
    if (restored.status !== "ok") throw new Error(restored.status)
    const next = this.actor(restored.value)
    const leave = this.subscribe(next)
    this.app.stop()
    this.app = next
    this.leave = leave
    this.world.restart()
    this.before = this.views()
  }

  /** Every open actor still decides events. */
  poke() {
    for (const path of open(this.app).keys())
      for (const event of events) {
        // An earlier event can close a child.
        const status = open(this.app).get(path)?.attempt(event).status ?? "ignored"
        expect(["accepted", "ignored", "refused"]).toContain(status)
      }
  }

  /** Nothing runs after a stop. */
  stop() {
    this.app.stop()
    expect(this.calls.every(({ signal }) => signal.aborted)).toBe(true)
    expect(this.clock.pending).toBe(0)
  }
  /** Every promise of a step resolves with the outcome of its task. */
  async outcomes() {
    this.world.root.close()
    for (const [promise, outcome] of this.follows)
      expect(await promise).toMatchObject(outcome() as object)
  }
}
