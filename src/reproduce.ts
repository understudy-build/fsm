import type { ChildModel, Plan, Services } from "./activity.js"
import type { Recorded, Recording } from "./inspect.js"
import type { Member, Place } from "./journal.js"
import type { Machine, RuntimeModel } from "./machine.js"
import { plain, snapshot, type Event, type Snapshot, type Transition } from "./model.js"
import { resumable } from "./saved.js"
import { play, type Fault, type Path, type Simulation } from "./simulate.js"
import { encodeKey, type Node } from "./tree.js"
import type { Tasks, Watches } from "./work.js"

type Answer = { status: string; state?: string; data?: unknown; reason?: unknown }
/** One thing that the machine did, as `Recorded` tells it. */
type Made = Answer & Partial<Fault> & { readonly in: Path }
/** How a recording ran on this machine. `sim` stands where it ended, or where it first differed. */
export type Reproduction<Sim> = { readonly sim: Sim } & (
  | { readonly status: "same" }
  | {
      readonly status: "different"
      /** The index in `recording.steps`. */
      readonly step: number
      readonly why: string
    }
)

/**
 * Run a recording again on a virtual clock, with the replies it holds and no services. An unchanged
 * machine takes the same steps. A fixed one stops at the first step that differs.
 */
export function reproduce<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  recording: Recording,
): Reproduction<Simulation<S, E, O, R, P, Tasks<S, E, T>, Watches<S, T>, T>> {
  const { since, start, subscribed, actors, steps } = parse(recording)
  const restore = usable(start, model as unknown as ChildModel)
  const plans = (model as unknown as RuntimeModel).plans
  const made: Made[] = []
  /** Where each child started that the recording has not used yet, by its index in `steps`. */
  const births = new Map([...steps.entries()].filter(([, { status }]) => status === "started"))
  const replies = steps.flatMap((step, index) => (answered(step) ? [index] : []))
  /** The child that starts now, and the step that told of it. */
  let child: { readonly path: Path; readonly birth?: Recorded | undefined } | undefined
  // First `wake` what a paused actor kept, which threw before the recording if it does. Then `join`
  // the actor where it ran. The simulation is `free` once it is returned, and throws like any other.
  let mode: "wake" | "join" | "replay" | "free" = "wake"
  const works = (path: Path) => actors.some(({ in: at, begun }) => begun && same(at, path))
  /** Use the first birth of a child, if it comes before the step at some index. */
  function take(path: Path, before = Infinity) {
    for (const [index, birth] of births) {
      if (index >= before) return
      if (same(birth.in, path) && births.delete(index)) return birth
    }
    return
  }
  const { view, clock, subscribe, pause, unmount } = play(model, {
    history: [],
    from: {
      now: since,
      restore,
      children: seeds(plans, () => {
        const { path } = child!
        // The owner of this child had begun its work without it, so it had failed to start.
        if (mode === "wake" || (mode === "join" && works(path.slice(0, -1)))) throw unborn
        const birth = child!.birth ?? take(path)
        return (
          birth && { state: birth.state, ...(birth.data !== undefined && { data: birth.data }) }
        )
      }),
    },
    idle: (path) => mode === "wake" && !works(path),
    onBirth(path) {
      // A child that the start holds has no birth, or one that comes before the next answer.
      const next = replies[made.filter(({ status }) => status !== "failed").length]
      child = { path, birth: mode === "wake" ? undefined : take(path, next) }
    },
    onStep({ event, step }, path) {
      if (mode !== "wake" && !regional(plans, path)) made.push({ ...answer(step), event, in: path })
    },
    onError(fault, path) {
      if (mode === "free") throw fault.cause
      if (fault.cause !== unborn) fail(fault, path)
    },
  })
  if (!subscribed && (works([]) || actors.length > 1)) {
    act(subscribe)
    pause()
  }
  mode = "join"
  if (subscribed) act(subscribe)
  mode = "replay"
  let cursor = 0

  function fail({ cause, event }: Fault, path: Path = []) {
    if (mode !== "wake")
      made.push({ status: event ? "cancelled" : "failed", cause, event, in: path })
  }
  /** A live actor goes on after a throw, so the replay does too. */
  function act<A>(command: () => A) {
    try {
      return command()
    } catch (cause) {
      return void fail({ cause })
    }
  }
  /** Let time pass as it did. A timer that was a little late then still lets the event go first. */
  function wait(at: number) {
    const { next, now } = clock
    const until = since + at
    if (until <= now) return
    const early = next !== undefined && next <= until && until - next <= jitter
    view.advance((early ? Math.max(now, next - 0.001) : until) - now)
  }
  /** Undefined when the machine made the step, or why it could not. */
  function drive({ at, event, in: path = [] }: Recorded): string | undefined {
    const { type, data } = event!
    let model = plans
    for (const [name] of path) model = childOf(model, name) ?? []
    const plan = source(model, type)
    if (plan?.kind !== "timer") wait(at)
    if (cursor < made.length) return
    const node = descend(view as unknown as Branch, path)
    if (!node) return `${titled(path)} is not running`
    if (!plan) return void node.send(event!)
    if (plan.kind === "timer") {
      if (clock.next === undefined) return `no timer is armed for "${type}"`
      while (cursor === made.length && clock.next !== undefined)
        view.advance(clock.next - clock.now)
      return
    }
    return reply(owner(node, model, type), { plan, type, data })
  }

  function run() {
    for (const [index, step] of steps.entries()) {
      const why = check(step, index)
      if (why) return { step: index, why }
    }
    const extra = made[cursor]
    return extra && { step: steps.length, why: `${named(extra)} followed` }
  }
  /** How the machine differs at one step, if it does. */
  function check(step: Recorded, index: number): string | undefined {
    const { status, in: path, at } = step
    if (status === "paused" || status === "resumed" || status === "stopped") {
      // A child stops and starts with its parent. A send to a stopped actor has an event.
      if (path || step.event) return
      act(() => {
        wait(at)
        if (status === "paused") view.pause()
        else if (status === "resumed") view.resume()
        // A component that unmounted still takes a send, and can mount again. A stopped actor does not.
        else if (steps.slice(index).some((later) => lives.has(later.status))) unmount()
        else view.stop()
      })
      return
    }
    const next = made[cursor]
    // An observer or a service can fail too.
    if (status === "failed" && next && !compare(step, next)) cursor++
    if (!answered(step)) return
    const why = next ? undefined : act(() => drive(step))
    if (why) return why
    const now = made[cursor++]
    return now ? compare(step, now) : `${named(step)} did nothing`
  }

  const difference = run()
  mode = "free"
  const sim = view as never
  return difference ? { status: "different", ...difference, sim } : { status: "same", sim }
}

const lifecycle = ({ in: path, status }: Recorded) => !path && /^(paus|resum|stopp)ed$/.test(status)
const answers = new Set<Recorded["status"]>(["accepted", "refused", "ignored", "cancelled"])
const lives = new Set<Recorded["status"]>(["resumed", ...answers])
/** Whether the machine decided on an event. One that was cancelled without an error never had its turn. */
const answered = ({ status, error }: Recorded) =>
  answers.has(status) && (status !== "cancelled" || error !== undefined)
/** Keeps a child from starting that was not there. */
const unborn = new Error("Not started yet")
// A browser can deliver a timer late, and an event that came before it was first all the same.
const jitter = 100

function malformed(): never {
  throw new TypeError("Expected a recording from record(app), or its JSON")
}

/** Keep the work that this machine can carry on, since it may have changed after the recording. */
function usable(node: unknown, model: ChildModel): Node {
  if (!plain(node)) return malformed()
  const { work, regions, children = {}, ...rest } = node
  if (typeof rest.state !== "string" || !plain(children)) return malformed()
  const at = rest as Snapshot
  const held = resumable({ work, regions }, { model, at })
  if (typeof held === "string") return malformed()
  const below: Record<string, Node["children"][string]> = Object.create(null)
  for (const plan of model.plans)
    if (plan.kind === "child")
      for (const { name, model } of plan.members) {
        const child = children[name]
        if (child === undefined) continue
        if (!plan.keys) below[name] = usable(child, model)
        else if (!plain(child)) malformed()
        else {
          const items = Object.entries(child).map(
            ([key, item]) => [key, usable(item, model)] as const,
          )
          below[name] = Object.fromEntries(items)
        }
      }
  return { ...at, ...held, children: below }
}

/** A recording can come from a file or a log, so check its shape before running it. */
function parse(input: unknown): Required<Recording> {
  const {
    version,
    since = 0,
    start,
    subscribed,
    actors,
    steps,
  } = (plain(input) ? input : {}) as Partial<Recording>
  const placed = (at: unknown) =>
    at === undefined ||
    (Array.isArray(at) &&
      at.every((part) => Array.isArray(part) && part.every((name) => typeof name === "string")))
  const whole = (step: Recorded | null) =>
    Number.isFinite(step?.at) &&
    placed(step!.in) &&
    (/^(started|paused|resumed|stopped|failed)$/.test(step!.status) ||
      typeof step!.event?.type === "string")
  if (
    version !== 1 ||
    !(since >= 0 && since < Infinity) ||
    !start ||
    ![undefined, true, false].includes(subscribed) ||
    (actors !== undefined &&
      !(
        Array.isArray(actors) &&
        actors.every((at) => typeof at?.begun === "boolean" && placed(at.in))
      )) ||
    !Array.isArray(steps) ||
    !steps.every(whole)
  )
    malformed()
  const waits = steps.find(lifecycle)?.status === "resumed"
  return {
    version,
    since,
    start,
    // An older recording tells it only when the actor resumes later, and then tells nothing of its work.
    subscribed: subscribed ?? !waits,
    actors: actors ?? (waits ? seated(start) : []),
    steps,
    dropped: 0,
  }
}

/** Every actor of a tree, as if all of them had begun their work. */
function seated({ children }: Node, place: Place = []): Member[] {
  const below = Object.entries(children ?? {}).flatMap(([name, child]) =>
    typeof child.state === "string"
      ? seated(child as Node, [...place, [name]])
      : Object.entries(child).flatMap(([key, node]) =>
          seated(node as Node, [...place, [name, key]]),
        ),
  )
  return [{ in: place, begun: true }, ...below]
}

const answer = (step: Transition<Snapshot, Event, unknown, unknown>["step"]): Answer =>
  step.status === "accepted"
    ? { status: step.status, ...snapshot<Snapshot>(step) }
    : (step as Answer)

type Members = { readonly name: string; readonly model: ChildModel }
const members = (plans: readonly Plan[], kind: "child" | "parallel") =>
  plans.flatMap((plan) => (plan.kind === kind ? (plan.members as readonly Members[]) : []))
const childOf = (plans: readonly Plan[], name: string) =>
  members(plans, "child").find((member) => member.name === name)?.model.plans

/** Regions move in the steps of their parent, which the recording already holds. */
function regional(plans: readonly Plan[], path: Path) {
  let at: readonly Plan[] | undefined = plans
  for (const [name] of path) {
    at = at && childOf(at, name)
    if (!at) return true
  }
  return false
}

/** Start each child where it started then, since the recording lacks the `initial` options. */
function seeds(
  plans: readonly Plan[],
  initial: () => Snapshot | undefined,
): NonNullable<Services["children"]> {
  return Object.fromEntries(
    members(plans, "child").map(({ name, model }) => [
      name,
      { initial, children: seeds(model.plans, initial) },
    ]),
  )
}

export type Operation = {
  readonly name: string
  readonly item?: unknown
  readonly resolve: (value: unknown) => boolean
  readonly reject: (error: unknown) => boolean
  readonly push?: (value: unknown) => boolean
  readonly fail?: (error: unknown) => boolean
}
export type Branch = {
  readonly children: Record<string, Branch | ReadonlyMap<unknown, Branch> | undefined>
  readonly pending: readonly Operation[]
  readonly streams: readonly Operation[]
  readonly send: (event: Event) => void
}
export type Site = {
  readonly plan: Exclude<Plan, { members: unknown }>
  readonly type: string
  readonly data: unknown
}

/** The declaration that sends this reply, in the machine or in one of its regions. */
function source(plans: readonly Plan[], type: string): Site["plan"] | undefined {
  for (const plan of plans) {
    if (plan.kind === "timer" && plan.event === type) return plan
    if (plan.kind === "task" && [plan.done, plan.fail, plan.each].includes(type)) return plan
    if (plan.kind === "watch" && [plan.each, plan.fail].includes(type)) return plan
    if (plan.kind !== "parallel") continue
    for (const { name, model } of plan.members) {
      const found = type.startsWith(name + ".") && source(model.plans, type.slice(name.length + 1))
      if (found) return found
    }
  }
  return undefined
}

/** The simulation of the region that a reply belongs to. */
function owner(node: Branch, plans: readonly Plan[], type: string): Branch {
  for (const { name, model } of members(plans, "parallel")) {
    const rest = type.slice(name.length + 1)
    if (!type.startsWith(name + ".") || !source(model.plans, rest)) continue
    const inner = node.children[name] as Branch | undefined
    if (inner) return owner(inner, model.plans, rest)
  }
  return node
}

function descend(view: Branch, path: Path): Branch | undefined {
  let node: Branch | undefined = view
  for (const [name, key] of path) {
    const child: Branch | ReadonlyMap<unknown, Branch> | undefined = node?.children[name]
    node =
      child instanceof Map
        ? [...child].find(([id]) => encodeKey(id) === key)?.[1]
        : (child as Branch | undefined)
  }
  return node
}
const titled = (path: Path) =>
  path.map(([name, key]) => (key ? `${name}[${keyed(key)}]` : name)).join(" › ")
/** A key as its declaration has it, with quotes only where a string looks like a number. */
function keyed(key: string) {
  const id = key.slice(2)
  if (key.startsWith("b:")) return id + "n"
  return /^s:-?\d/.test(key) ? `"${id}"` : id
}

export function reply(node: Branch, { plan, type, data }: Site): string | undefined {
  const { name } = plan
  const jobs = (plan.kind === "watch" ? node.streams : node.pending).filter(
    (job) => job.name === name,
  )
  const missing = `${name} is not running, so "${type}" cannot arrive`
  const keyed = jobs.some(({ item }) => item !== undefined)
  type Part = { readonly id: unknown; readonly value?: unknown; readonly cause?: unknown }
  const pick = (id: unknown) => jobs.find(({ item }) => item === id)
  if (type.endsWith(".fail")) {
    const job = keyed ? pick((data as Part).id) : jobs.at(-1)
    if (!job) return missing
    ;(plan.kind === "watch" ? job.fail! : job.reject)(keyed ? (data as Part).cause : data)
  } else if (type.endsWith(".each")) {
    const job = keyed ? pick((data as Part).id) : jobs.at(-1)
    if (!job) return missing
    job.push!(keyed ? (data as Part).value : data)
  } else if (keyed) {
    // A batch replies once, with the results of all its items.
    for (const { id, value } of data as readonly Part[]) {
      const job = pick(id)
      if (!job) return missing
      job.resolve(value)
    }
  } else {
    if (!jobs.length) return missing
    jobs.at(-1)!.resolve(data)
  }
  return undefined
}

const same = (a: Path = [], b: Path = []) => JSON.stringify(a) === JSON.stringify(b)
/** The event of a step, or what failed without one. */
const named = ({
  event,
  cause,
}: {
  readonly event?: Event | undefined
  readonly cause?: unknown
}) => (event ? `"${event.type}"` : String(cause))

function compare(then: Recorded, now: Made): string | undefined {
  const event = named(then)
  const [was, is] = [then.in ?? [], now.in]
  if (then.event?.type !== now.event?.type || !same(was, is)) {
    const place = (path: Path) => (path.length ? ` in ${titled(path)}` : "")
    return `${event}${place(was)} came next then, and ${named(now)}${place(is)} comes next now`
  }
  if (then.status !== now.status) {
    if (now.status === "cancelled") return `${event} throws ${String(now.cause)}`
    if (then.status === "cancelled")
      return `${event} threw ${then.error} then, and does not throw now`
    return `${event} was ${then.status} then, and is ${now.status} now`
  }
  if (then.status === "accepted" && then.state !== now.state)
    return `${event} led to ${then.state} then, and leads to ${now.state} now`
  const field = then.status === "refused" ? "reason" : "data"
  // Engines word the same error in their own way, so only the throw itself has to match.
  const at = /^(accepted|refused)$/.test(then.status) && differ(then[field], now[field], field)
  return at ? `${event} gives another ${at}` : undefined
}

/**
 * The path to the first difference. A recording may have been through JSON, which drops undefined
 * fields and the class of an error, so neither counts.
 */
function differ(
  then: unknown,
  now: unknown,
  path: string,
  above: unknown[] = [],
): string | undefined {
  if (Object.is(then, now) || typeof now === "function" || above.includes(now)) return undefined
  if (now instanceof Date) return +now === +new Date(then as string) ? undefined : path
  if (now instanceof Error)
    return (then as Error | undefined)?.message === now.message ? undefined : path
  if (now instanceof Map && then instanceof Map)
    return differ([...then], [...now], path, [...above, now])
  if (now instanceof Set && then instanceof Set)
    return differ([...then], [...now], path, [...above, now])
  if (!then || !now || typeof then !== "object" || typeof now !== "object") return path
  if (Array.isArray(then) !== Array.isArray(now)) return path
  for (const key of new Set([...Object.keys(then), ...Object.keys(now)])) {
    const [a, b] = [then, now].map((value) => (value as Record<string, unknown>)[key])
    const found = differ(a, b, `${path}.${key}`, [...above, now])
    if (found) return found
  }
  return undefined
}
