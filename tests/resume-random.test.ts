import { expect, test } from "vitest"
import * as z from "zod"

import { deadline, debounce } from "../src/activities.js"
import { child, group, parallel, position } from "../src/compose.js"
import * as f from "../src/index.js"
import * as persist from "../src/persist.js"
import { virtualClock } from "../src/verify.js"
import { when } from "../src/workflow.js"

// Two actors take the same random steps on random machines. The first one never stops. The second
// one is saved and restored between the steps, or takes a step as a pure position. Nobody may be
// able to tell them apart by their states, their saves or the calls of their tasks.

type Data = { readonly n: number }
type Model = f.Machine<f.Snapshot, f.Event, unknown, unknown, {}, unknown, never>
type App = {
  get(): f.Snapshot
  attempt(event: string): unknown
  stop(): void
  children: Record<string, App | undefined>
}
type Call = { path: string; input: unknown; runId: string; signal: AbortSignal; reply(): void }
type Entry = { name: string; due?: number }

/** The rules hold only while this is on, as when a new release brings them. */
const release = { on: false }
const events = ["go", "turn", "bump"]

function dice(seed: number) {
  let a = seed
  function roll() {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
  return {
    below: (n: number) => Math.floor(roll() * n),
    chance: (p: number) => roll() < p,
    pick: <A>(items: readonly A[]): A => items[Math.floor(roll() * items.length)]!,
  }
}
type Dice = ReturnType<typeof dice>

const Count = f.schema(z.strictObject({ n: z.number() }))
const same = ({ n }: Data) => ({ n })
const more = ({ n }: Data) => ({ n: n + 1 })

/** A machine of four states, of which a group shares two. Its rules only go forward. */
function flat({ pick, chance, below }: Dice, { debounced }: { debounced: boolean }) {
  const states = ["a", "b", "c", "z"]
  // An integer is a name that an object always lists first.
  const names = ["7", "x", "3", "y", "w", "1", "v"]
  const tasks: string[] = []
  const to = (state: string) => f.to(state as never, pick([same, more]) as never)
  function work() {
    const row: Record<string, unknown> = {}
    for (let i = below(3); i > 0 && names.length; i--) {
      const name = names.shift()!
      const kind = below(debounced ? 5 : 4)
      const ms = pick([0, 3, 5, 5, 8])
      // Whatever can be due at once ends in the last state, so that no two states take turns forever.
      if (kind === 0) row[name] = f.after(ms, pick([f.stay(same as never), to("z")]) as never)
      else if (kind === 1)
        row[name] = f.after(
          (ms || 5) as number,
          {
            key: ({ n }: Data) => n,
            next: to(pick(states)),
          } as never,
        )
      else if (kind === 2) row[name] = deadline(() => 2 + 5 * ms, to("z") as never)
      else if (kind === 3) {
        tasks.push(name)
        const done = pick([f.stay(more as never), to(pick(states))])
        row[name] = f.task({ ...(chance(0.7) && { input: "n" }), done, fail: "z" } as never)
      } else row[name] = debounce(ms || 5, to(pick(states)) as never)
    }
    return row
  }
  function state(name: string) {
    const row: Record<string, unknown> = { tick: f.stay(same as never), ...work() }
    for (const event of events)
      if (chance(0.7))
        row[event] = chance(0.4) ? f.stay(pick([same, more]) as never) : to(pick(states))
    const later = states.slice(states.indexOf(name) + 1)
    if (!debounced && later.length && chance(0.5))
      row["rule-" + name] = when(() => release.on, to(pick(later)) as never)
    return f.on(Count, row as never)
  }
  const [first, second] = pick([
    ["a", "b"],
    ["a", "c"],
  ])
  const rest = states.filter((name) => name !== first && name !== second && name !== "z")
  const model = f.machine(
    { state: "a", data: { n: 0 } } as never,
    {
      pair: group({ [first!]: state(first!), [second!]: state(second!) } as never, work() as never),
      ...Object.fromEntries(rest.map((name) => [name, state(name)])),
      z: f.on(Count, { tick: f.stay(same as never), go: to("a") } as never),
    } as never,
  )
  return { model: model as unknown as Model, tasks }
}

type Build = {
  model: Model
  /** The services of the actor, which tell every call to `hear`. */
  services(hear: (path: string) => object): object
}
function build(dice: Dice, { debounced }: { debounced: boolean }): Build {
  const part = () => flat(dice, { debounced })
  const own = (tasks: string[], path: string, hear: (path: string) => object) => ({
    ...(tasks.length && {
      tasks: Object.fromEntries(tasks.map((name) => [name, hear(path + name)])),
    }),
  })
  const shape = dice.below(4)
  if (shape === 0) {
    const { model, tasks } = part()
    return { model, services: (hear) => own(tasks, "", hear) }
  }
  const [left, right] = [part(), part()]
  const below = (hear: (path: string) => object) => ({
    children: { left: own(left.tasks, "left.", hear), right: own(right.tasks, "right.", hear) },
  })
  const limit = f.after(dice.pick([4, 9]), dice.pick(["rest", f.stay()]) as never)
  const rule = !debounced && dice.chance(0.3) && { skip: when(() => release.on, "rest" as never) }
  const row = { ...(dice.chance(0.6) && { limit }), ...rule }
  if (shape === 1) {
    const both = {
      ...row,
      tick: f.stay(),
      left: child(left.model as never),
      right: child(right.model as never),
    }
    const model = f.machine("page", {
      page: both,
      rest: { tick: f.stay(), back: "page" },
    } as never)
    return { model: model as unknown as Model, services: below }
  }
  const both = parallel({ left: left.model, right: right.model } as never) as unknown as (
    row: object,
  ) => object
  const page = { page: both(row), rest: { tick: f.stay(), back: "page" } }
  if (shape === 2)
    return { model: f.machine("page", page as never) as unknown as Model, services: below }
  const nested = f.machine("page", page as never)
  const model = f.machine("top", { top: parallel({ inner: nested } as never) } as never)
  return {
    model: model as unknown as Model,
    services: (hear) => ({ children: { inner: below((path) => hear("inner." + path)) } }),
  }
}

/** One of the two actors, in the process that runs it now. */
function lineage({ model, services }: Build, clock: ReturnType<typeof virtualClock>) {
  const codec = persist.tree(model as never)
  const labels = new Map<string, number>()
  const label = (id: string) => labels.get(id) ?? labels.set(id, labels.size).get(id)
  let calls: Call[] = []
  const hear =
    (path: string) =>
    (input: unknown, { runId, signal }: Call) =>
      new Promise<void>((resolve) => {
        function reply() {
          calls = calls.filter((other) => other !== call)
          resolve()
        }
        // A task without a declared input reads the current data, which a restart can find changed.
        const call = { path, input: typeof input === "number" && input, runId, signal, reply }
        calls.push(call)
      })
  const start = (restore?: unknown) =>
    f.actor(model as never, { clock, ...services(hear as never), restore } as never) as App
  let app = start()
  const save = () => {
    const saved = codec.save(app as never)
    if (saved.status !== "ok") throw new Error(JSON.stringify(saved))
    return saved.value
  }
  const read = (text: string) => {
    const restored = codec.restore(text) as { status: string; value?: unknown }
    if (restored.status !== "ok") throw new Error(JSON.stringify(restored))
    return restored.value
  }
  function restart(text: string) {
    app.stop()
    calls = []
    app = start(read(text))
  }
  return {
    get app() {
      return app
    },
    open: () => calls.filter(({ signal }) => !signal.aborted),
    /** Restore a save. The clock stands still between the two actors. */
    move: () => restart(save()),
    /** Stand on a position without an actor, take a step if there is one, and go on from there. */
    place(event?: string) {
      const placed = position(model as never, { restore: read(save()) } as never) as never as {
        next: Record<string, (() => { status: string; position: never }) | undefined>
      }
      const step = event === undefined ? undefined : placed.next[event]?.()
      const saved = codec.save(step?.status === "accepted" ? step.position : (placed as never))
      if (saved.status !== "ok") throw new Error(JSON.stringify(saved))
      restart(saved.value)
    },
    /** All that anyone can see. A run ID counts by the place where it came up first. */
    seen: () => ({
      save: JSON.parse(save(), (key, value) =>
        key === "id" ? label(value) : key === "work" && Array.isArray(value) ? order(value) : value,
      ),
      calls: calls
        .filter(({ signal }) => !signal.aborted)
        .map(({ path, input, runId }) => [path, input, label(runId)].join())
        .sort(),
    }),
  }
}
/** Only the order of running timers decides anything. */
function order(work: readonly Entry[]) {
  const timers = work.filter(({ due }) => due !== undefined)
  const rest = work.filter(({ due }) => due === undefined)
  return [...timers, ...rest.sort((a, b) => (a.name < b.name ? -1 : 1))]
}

async function compare(seed: number) {
  const random = dice(seed)
  const debounced = random.chance(0.3)
  const machine = build(random, { debounced })
  const clocks = [virtualClock(), virtualClock()] as const
  const [steady, moving] = [lineage(machine, clocks[0]), lineage(machine, clocks[1])]
  const log: string[] = []
  const both = (run: (line: typeof steady) => void) => [steady, moving].forEach(run)
  const kids = ({ app }: typeof steady) =>
    ["left", "right"].flatMap((name) => app.children[name] ?? [])
  function check() {
    expect({ seed, log, ...moving.seen() }).toEqual({ seed, log, ...steady.seen() })
  }
  check()
  for (let i = 0; i < 14; i++) {
    const kind = random.below(debounced ? 5 : 6)
    if (kind === 0) {
      const ms = random.below(6)
      log.push("advance " + ms)
      for (const clock of clocks) clock.advance(ms)
    } else if (kind === 1) {
      log.push("restore")
      moving.move()
    } else if (kind === 2) {
      const event = random.pick([...events, "back"])
      log.push("pure " + event)
      steady.app.attempt(event)
      moving.place(event)
    } else if (kind === 3) {
      const event = random.pick([...events, "back"])
      const at = random.below(3)
      log.push(`send ${event} to ${at}`)
      both((line) => void [line.app, ...kids(line)][at]?.attempt(event))
    } else if (kind === 4) {
      const { length } = steady.open()
      if (!length) continue
      const at = random.below(length)
      // A restart can call the services in another order, so go by name.
      const { path } = steady.open()[at]!
      log.push("reply to " + path)
      both((line) =>
        line
          .open()
          .find((call) => call.path === path)!
          .reply(),
      )
      for (let turn = 0; turn < 12; turn++) await Promise.resolve()
    } else {
      const pure = random.chance(0.5)
      log.push(pure ? "release to a position" : "release")
      release.on = true
      steady.app.attempt("tick")
      for (const kid of kids(steady)) kid.attempt("tick")
      if (pure) moving.place()
      else moving.move()
      release.on = false
    }
    check()
  }
  both((line) => line.app.stop())
}

// In blocks, so that a slow machine reaches the end of each one in time.
test.each(Array.from({ length: 8 }, (_, block) => block * 50))(
  "a restored actor does what it would have done without a restart, from seed %i",
  async (start) => {
    for (let seed = start; seed < start + 50; seed++) await compare(seed)
  },
)
