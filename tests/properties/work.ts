import * as fc from "fast-check"
import { z } from "zod"

import { child, group, parallel } from "../../src/compose.js"
import * as f from "../../src/index.js"
import { compile, follow, rule, type Outcome, type Place, type Rule } from "./machines.js"

// Machines with tasks, timers and children, and an interpreter for them that shares no code with the
// library. `World` keeps the clock, and `Session` follows the rules of docs/work.md, docs/timing.md
// and docs/composition.md.

type Key = "visit" | "n" | "parity"
/** Work belongs to one state, or to the group that holds `a` and `b`. */
type Shared = { name: string; when: boolean }
type Task = Shared & { kind: "task"; key: Key; finish: boolean; done: Rule; fail: Rule }
type Timer = Shared & { kind: "timer"; key: Key; ms: number; next: Rule }
type Child = Shared & { kind: "child"; each: boolean; spec: Spec; done: Rule }
type Work = Task | Timer | Child
type Row = { on: Record<string, Rule>; work: readonly Work[] }
export type Spec = { initial: string; n: number; rows: Record<string, Row>; common: Row }
/** Two machines that share every event, inside a state that can end or start over. */
export type Pair = { one: Spec; two: Spec }

const grouped = new Set(["a", "b"])
export const events = ["x", "y", "z"]
type Data = { n: number }
const even = ({ n }: Data) => n % 2 === 0
const keys = {
  visit: () => 0,
  n: ({ n }: Data) => n,
  parity: ({ n }: Data) => n % 2,
} satisfies Record<Key, (data: Data) => number>
/** The members of a keyed child change, and change order, with the number. */
const members = ({ n }: Data) => [[], ["p"], ["p", "q"], ["q", "p"], ["q"]][n]!

function works(states: readonly string[], prefix: string, nested: boolean) {
  const shared = { when: fc.boolean() }
  const key = fc.constantFrom<Key>("visit", "n", "parity")
  const kind = <K extends string>(name: K) => fc.constant(name)
  const next = rule(states)
  const task = fc.record({
    ...shared,
    kind: kind("task"),
    key,
    finish: fc.boolean(),
    done: next,
    fail: next,
  })
  const timer = fc.record({
    ...shared,
    kind: kind("timer"),
    key,
    ms: fc.constantFrom(10, 20, 30),
    next,
  })
  const member = nested
    ? [
        fc.record({
          ...shared,
          kind: kind("child"),
          each: fc.boolean(),
          spec: specs({ nested: false }),
          done: next,
        }),
      ]
    : []
  return fc
    .array(fc.oneof(task, timer, ...member), { maxLength: 2 })
    .map((list) => list.map((work, index) => ({ ...work, name: `${prefix}${index}` }) as Work))
}

/** A child leaves through `end`. A root that arrives there waits for an event. */
export function specs({ nested }: { nested: boolean }): fc.Arbitrary<Spec> {
  const states = ["a", "b", "c", "end"]
  const on = (names: readonly string[]) =>
    fc.record(Object.fromEntries(names.map((name) => [name, rule(states)])), { requiredKeys: [] })
  const row = (prefix: string, names: readonly string[]) =>
    fc.record({ on: on(names), work: works(states, prefix, nested) })
  return fc.record({
    initial: fc.constantFrom("a", "b", "c"),
    n: fc.nat(4),
    rows: fc.record(Object.fromEntries(states.map((state) => [state, row(state, ["x", "y"])]))),
    common: row("g", ["z"]),
  }) as fc.Arbitrary<Spec>
}

const data = z.strictObject({ n: z.number() })
type Reply = { n: number }

// The options are only known at run time.
const declare = f.task as (result: unknown, options: object) => unknown

/** Runs before every callback of the machine, so that a test can make any of them throw. */
type Strike = () => void

function work(found: Work, strike: Strike): unknown {
  const armed =
    <A extends unknown[], B>(callback: (...args: A) => B) =>
    (...args: A) => {
      strike()
      return callback(...args)
    }
  const when = found.when ? { when: armed(even) } : {}
  switch (found.kind) {
    case "task":
      return declare(f.data<Reply>, {
        ...when,
        key: armed<[Data], number>(keys[found.key]),
        ...(found.finish && { onUnsubscribe: "finish" }),
        done: compile(
          found.done,
          armed(({ n }: Reply) => n),
        ),
        fail: compile(
          found.fail,
          armed(() => 0),
        ),
      })
    case "timer":
      return f.after(found.ms, {
        ...when,
        key: armed<[Data], number>(keys[found.key]),
        next: compile(
          found.next,
          armed(() => 0),
        ),
      } as never)
    case "child":
      return found.each
        ? child(build(found.spec, strike)).each(
            armed(members) as never,
            {
              ...when,
              done: {
                end: compile(
                  found.done,
                  armed(({ value }: { value: Reply }) => value.n),
                ),
              },
            } as never,
          )
        : child(build(found.spec, strike), {
            ...when,
            done: {
              end: compile(
                found.done,
                armed(({ n }: Reply) => n),
              ),
            },
          } as never)
  }
}

type Any = f.Machine<Place, { type: string }, never, string, {}, Place, never>
export function build({ initial, n, rows, common }: Spec, strike: Strike = () => {}): Any {
  const cells = ({ on, work: list }: Row) =>
    Object.fromEntries([
      ...Object.entries(on).map(([event, found]) => [
        event,
        compile(found, () => {
          strike()
          return 0
        }),
      ]),
      ...list.map((found) => [found.name, work(found, strike)]),
    ])
  const table = (names: readonly string[]) =>
    Object.fromEntries(
      names.map((state) => [state, f.on(f.schema(data), cells(rows[state]!) as never)]),
    )
  const { a, b, ...others } = table(Object.keys(rows))
  return f.machine(
    { state: initial, data: { n } } as never,
    { shared: group({ a, b } as never, cells(common) as never), ...others } as never,
  ) as unknown as Any
}

export const isPair = (spec: Spec | Pair): spec is Pair => "one" in spec
export function pair({ one, two }: Pair, strike?: Strike): Any {
  const regions = { one: build(one, strike), two: build(two, strike) }
  return f.machine("on", {
    on: (parallel(regions as never) as unknown as (row: object) => object)({
      again: f.to("on"),
      flip: "off",
    }),
    off: { flip: "on" },
  } as never) as unknown as Any
}

export type Settled =
  | { status: "done"; value: Reply }
  | { status: "failed"; error: Error }
  | { status: "cancelled" | "stopped" }
/** One run of a task or a timer. It keeps its place after it settles, until its owner or key goes. */
export type Run = {
  key: number
  started: boolean
  settled?: true
  outcome?: Settled
  due?: { at: number; id: number }
}
export type Pending = { path: string; n: number; run: Run; settle: (outcome: Settled) => void }
export type Tree = { state: string; data: unknown } & {
  children: Record<string, Tree | (readonly [string, Tree])[]>
}

export class World {
  now = 0
  running = true
  /** Every task that started, in order. */
  readonly started: string[] = []
  readonly pending = new Map<string, Pending>()
  readonly timers = new Map<Run, () => void>()
  private ids = 0
  readonly root: Session | Regions

  constructor(spec: Spec | Pair) {
    this.root = isPair(spec) ? new Regions(this, spec) : new Session(this, { spec, path: "" })
    this.root.begin()
  }
  arm(run: Run, ms: number, fire: () => void) {
    // A restored timer keeps its time. Its turn among the timers of other machines starts anew.
    run.due = { at: run.due?.at ?? this.now + ms, id: this.ids++ }
    this.timers.set(run, fire)
  }
  /** Timers fire by due time, then in the order in which they were armed. */
  private first() {
    return [...this.timers].sort(([{ due: a }], [{ due: b }]) => a!.at - b!.at || a!.id - b!.id)[0]
  }
  get next() {
    return this.first()?.[0].due!.at
  }
  advance(ms: number) {
    const end = this.now + ms
    for (let timer = this.first(); timer && timer[0].due!.at <= end; timer = this.first()) {
      const [run, fire] = timer
      this.now = run.due!.at
      this.timers.delete(run)
      fire()
    }
    this.now = end
  }
  pause() {
    this.running = false
    this.root.pause()
  }
  resume() {
    this.running = true
    this.root.begin()
  }
  /** Save, stop and carry on from there. */
  restart() {
    this.root.store()
    this.running = true
    this.root.begin()
  }
}

type Slot = { session?: Session; saved?: Session; finished?: true }
/** The tasks that a send follows, by name. */
type Follows = Map<string, Run | "skipped">
type Answer = Outcome & { follows?: Follows }

class Session {
  place: Place
  /** A new visit revokes the views of the one before. */
  visit = {}
  private readonly runs = new Map<Work, Run>()
  private readonly slots = new Map<Work, Map<string, Slot>>()
  private readonly plans: { work: Work; owns: (state: string) => boolean; shared: boolean }[]
  private closed = false

  constructor(
    private readonly world: World,
    private readonly options: {
      spec: Spec
      path: string
      exit?: (session: Session) => void
      /** Regions decide every event together. */
      regions?: Regions
    },
  ) {
    const { spec } = options
    this.place = { state: spec.initial, data: { n: spec.n } }
    const plans = [
      ...spec.common.work.map((found) => ({
        work: found,
        owns: (at: string) => grouped.has(at),
        shared: true,
      })),
      ...Object.entries(spec.rows).flatMap(([state, { work: list }]) =>
        list.map((found) => ({ work: found, owns: (at: string) => at === state, shared: false })),
      ),
    ]
    // Timers are armed first. Tasks and children then start as declared, a group before its states.
    this.plans = [
      ...plans.filter(({ work: { kind } }) => kind === "timer"),
      ...plans.filter(({ work: { kind } }) => kind !== "timer"),
    ]
  }

  tree(): Tree {
    const children: Tree["children"] = {}
    for (const [{ name, ...found }, slots] of this.slots) {
      const open = [...slots].flatMap(([id, { session }]) =>
        session ? [[id, session.tree()] as const] : [],
      )
      if (found.kind !== "child" || !open.length) continue
      children[name] = found.each ? open : open[0]![1]
    }
    return { ...this.place, children }
  }
  /** Every open session of the tree, the parent first. */
  *open(): Generator<Session> {
    yield this
    for (const { work: found } of this.plans)
      for (const { session } of this.slots.get(found)?.values() ?? [])
        if (session) yield* session.open()
  }
  get path() {
    return this.options.path
  }

  attempt(event: string): Answer {
    if (this.options.regions) return this.options.regions.attempt(event, this)
    const found = this.rule(event)
    if (!found) return { status: "ignored" }
    const follows: Follows = new Map()
    return { ...this.take(found, 0, follows), follows }
  }
  rule(event: string) {
    const { rows, common } = this.options.spec
    return rows[this.place.state]!.on[event] ?? (this.shared() ? common.on[event] : undefined)
  }
  private shared() {
    return grouped.has(this.place.state)
  }

  private take(found: Rule, value = 0, follows?: Follows): Outcome {
    const outcome = this.commit(found, value, follows)
    if (outcome.status !== "accepted") return outcome
    if (this.exits) this.options.exit!(this)
    else if (this.world.running) this.begin()
    return outcome
  }
  private get exits() {
    return this.options.exit && this.place.state === "end"
  }
  /** Move, and end the work that does not survive it. Nothing starts yet. */
  commit(found: Rule, value = 0, follows?: Follows): Outcome {
    const from = this.place
    const [outcome, next] = follow(found, from, value)
    if (outcome.status !== "accepted") return outcome
    // Only "stay" and the fallback of "enter if even" remain in the visit.
    const stays =
      found.kind === "stay" ||
      found.kind === "refuse above" ||
      (found.kind === "enter if even" && from.data.n % 2 !== 0)
    this.place = next
    if (!stays) this.visit = {}
    this.select(
      (shared) => stays || (shared && grouped.has(from.state)),
      this.exits ? "none" : follows,
    )
    return outcome
  }

  /** Cancel the work that lost its owner, its condition or its key, and reserve what comes next. */
  private select(keeps: (shared: boolean) => boolean, follows?: Follows | "none") {
    const { state, data: now } = this.place
    for (const { work: found, owns, shared } of this.plans) {
      const wanted = follows !== "none" && owns(state) && (!found.when || even(now))
      if (found.kind === "child") {
        const before = keeps(shared) && wanted ? this.slots.get(found) : undefined
        const next = new Map<string, Slot>()
        for (const id of wanted ? (found.each ? members(now) : [""]) : [])
          next.set(id, before?.get(id) ?? {})
        for (const [id, { session }] of this.slots.get(found) ?? [])
          if (next.get(id)?.session !== session) session?.close()
        this.slots.set(found, next)
        continue
      }
      const run = this.runs.get(found)
      const key = keys[found.key](now)
      if (run && (!wanted || !keeps(shared) || run.key !== key)) this.drop(found, "cancelled")
      if (wanted && !this.runs.has(found)) this.runs.set(found, { key, started: false })
      if (found.kind === "task" && follows && follows !== "none")
        follows.set(found.name, wanted ? this.runs.get(found)! : "skipped")
    }
  }
  private drop(found: Work, status: "cancelled" | "stopped") {
    const run = this.runs.get(found)
    if (!run) return
    this.runs.delete(found)
    this.world.timers.delete(run)
    this.world.pending.delete(this.options.path + found.name)
    run.outcome ??= { status }
  }

  /** Start what is due to run, in the order in which the machine declares it. */
  begin() {
    this.closed = false
    this.select(() => true)
    const { visit } = this
    // The timers of a save start first, in the order in which they started before.
    const resumed = [...this.runs]
      .filter(([, run]) => run.due && !run.started)
      .toSorted(([, a], [, b]) => a.due!.id - b.due!.id)
    for (const [found] of resumed) this.run(found as Timer)
    for (const { work: found } of this.plans) {
      if (this.closed || this.visit !== visit) return
      if (found.kind === "child") this.open_(found)
      else this.run(found)
    }
  }
  private run(found: Task | Timer) {
    const run = this.runs.get(found)
    if (!run || run.started) return
    run.started = true
    if (found.kind === "timer")
      return this.world.arm(run, found.ms, () => {
        run.settled = true
        this.take(found.next)
      })
    const path = this.options.path + found.name
    const { n } = this.place.data
    this.world.started.push(`${path} ${n}`)
    this.world.pending.set(path, {
      path,
      n,
      run,
      settle: (outcome) => {
        this.world.pending.delete(path)
        run.settled = true
        run.outcome = outcome
        if (outcome.status === "done") this.take(found.done, outcome.value.n)
        else this.take(found.fail)
      },
    })
  }
  private open_(found: Child) {
    for (const [id, slot] of this.slots.get(found) ?? []) {
      if (slot.finished) continue
      if (slot.session) {
        // It starts again what a pause of its parent cancelled.
        slot.session.begin()
        continue
      }
      const session =
        slot.saved ??
        new Session(this.world, {
          spec: found.spec,
          path: `${this.options.path}${found.name}${found.each ? `[${id}]` : ""}/`,
          exit: (closing) => {
            delete slot.session
            slot.finished = true
            this.take(found.done, closing.place.data.n)
          },
        })
      delete slot.saved
      slot.session = session
      session.begin()
    }
  }

  pause() {
    for (const { work: found } of this.plans) {
      // Children stay open and pause their own work.
      if (found.kind === "child")
        for (const { session } of this.slots.get(found)?.values() ?? []) session?.pause()
      // A pause does not leave the state, so work that settled stays settled.
      else if (!this.runs.get(found)?.settled && !(found.kind === "task" && found.finish))
        this.drop(found, "cancelled")
    }
  }
  /** What settled stays settled. A task runs again, and a timer keeps its time. */
  store() {
    this.closed = true
    this.visit = {}
    for (const { work: found } of this.plans) {
      if (found.kind === "child") {
        for (const slot of this.slots.get(found)?.values() ?? []) {
          if (!slot.session) continue
          slot.session.store()
          slot.saved = slot.session
          delete slot.session
        }
        continue
      }
      const run = this.runs.get(found)
      if (!run) continue
      if (run.settled) {
        // A save does not hold the result, so a later step cannot report it.
        this.runs.set(found, { ...run, outcome: { status: "cancelled" } })
        continue
      }
      this.drop(found, "stopped")
      this.runs.set(found, { key: run.key, started: false, ...(run.due && { due: run.due }) })
    }
  }
  /** Keep the place of each child, but none of its work. */
  private shelve(found: Child) {
    for (const slot of this.slots.get(found)?.values() ?? []) {
      if (!slot.session) continue
      slot.session.close()
      slot.saved = slot.session
      delete slot.session
    }
  }
  /** A parent stops the children that it closes. A state that it leaves cancels its regions. */
  close(status: "cancelled" | "stopped" = "stopped") {
    this.closed = true
    this.visit = {}
    for (const { work: found } of this.plans) {
      if (found.kind === "child") this.shelve(found)
      else this.drop(found, status)
    }
  }
}

/** The rules of parallel regions in docs/composition.md. No region of this machine has children. */
class Regions {
  readonly path = ""
  visit = {}
  /** Nothing while the state that runs them is not the current one. */
  private regions: Record<string, Session> = {}

  constructor(
    private readonly world: World,
    private readonly pair: Pair,
  ) {
    this.enter()
  }
  private enter() {
    this.regions = Object.fromEntries(
      Object.entries(this.pair).map(([name, spec]) => [
        name,
        new Session(this.world, { spec, path: name + "/", regions: this }),
      ]),
    )
  }
  private get sessions() {
    return Object.values(this.regions)
  }
  private get on() {
    return this.sessions.length > 0
  }

  tree(): Tree {
    if (!this.on) return { state: "off", data: undefined, children: {} }
    const named = <T>(read: (session: Session) => T) =>
      Object.fromEntries(
        Object.entries(this.regions).map(([name, session]) => [name, read(session)]),
      )
    return {
      state: "on",
      data: named(({ place }) => place),
      children: named((session) => session.tree()),
    }
  }
  *open(): Generator<Session | Regions> {
    yield this
    yield* this.sessions
  }

  /** An event reaches every region, through whichever handle it came. */
  attempt(event: string, by?: Session): Answer {
    if (event === "flip" || (event === "again" && this.on)) return this.move(event)
    const answers = this.sessions.flatMap((session) => {
      const found = session.rule(event)
      return found ? [{ session, found, outcome: follow(found, session.place)[0] }] : []
    })
    // One region that refuses keeps all of them where they are.
    const refused = answers.find(({ outcome }) => outcome.status === "refused")
    if (refused) return refused.outcome
    const follows: Follows = new Map()
    for (const { session, found } of answers)
      session.commit(found, 0, session === by ? follows : undefined)
    if (this.world.running) for (const { session } of answers) session.begin()
    // A handle answers for its own region.
    const heard = by ? answers.some(({ session }) => session === by) : answers.length > 0
    return heard ? { status: "accepted", follows } : { status: "ignored" }
  }
  private move(event: "flip" | "again"): Answer {
    const leaves = event === "flip" && this.on
    for (const session of this.sessions) session.close("cancelled")
    this.visit = {}
    if (leaves) this.regions = {}
    else this.enter()
    if (this.world.running) this.begin()
    return { status: "accepted", follows: new Map() }
  }

  begin() {
    for (const session of this.sessions) session.begin()
  }
  pause() {
    for (const session of this.sessions) session.pause()
  }
  store() {
    this.visit = {}
    for (const session of this.sessions) session.store()
  }
  close() {
    for (const session of this.sessions) session.close()
  }
}
