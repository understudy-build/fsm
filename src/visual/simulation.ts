import { begin, entriesOf, goals, inside, stepsOf, takes } from "../facts.js"
import { label, scopeOf, teller, title, type Entry, type Running, type Scope } from "../journal.js"
import { reply, type Branch } from "../reply.js"
import { reproduce } from "../reproduce.js"
import { tape } from "../tape.js"
import type { RuntimeModel } from "../transition.js"

type Clock = {
  readonly now: number
  readonly next?: number
  readonly advance: (ms: number) => void
}
/** A copy of an actor on a clock that stands still, whose services answer when the reader says. */
export type Copy = {
  readonly root: Scope
  readonly view: Branch & Clock
  /** The last thing that it repeated. What follows is simulated. */
  readonly since: Entry | undefined
  /** Why the copy could not repeat what the actor did. */
  readonly differs?: string
}

/** One way that a simulation went. Going back and sending something else starts another. */
export type Run = Copy & { readonly name: string }
export type Simulation = {
  /** The actor and the step that it copies. */
  readonly of: Scope
  readonly at: Entry | undefined
  runs: readonly Run[]
  run: Run
}

/** Copy an actor as it stood after one of its steps, by running its history again. */
export function copy(scope: Scope, at?: Entry): Copy {
  const { root } = scope.log
  // An actor that stopped or lost its subscribers does nothing, so go back to when it ran.
  const until =
    at ?? [...stepsOf(root)].reverse().find(({ kind }) => kind !== "stop" && kind !== "pause")
  const result = reproduce(root.model as RuntimeModel, tape(root.log, until))
  const view = result.sim as unknown as Copy["view"]
  const made = scopeOf(view)!
  return {
    root: made,
    view,
    since: entriesOf(made).at(-1),
    ...(result.status === "different" && { differs: result.why }),
  }
}

/** Something that can happen next: an event of a user, or an answer of the work that runs. */
export type Move = {
  readonly scope: Scope
  readonly type: string
  /** Where it leads. */
  readonly to: string
  /** The work that sends it. */
  readonly job?: Running
}

/** What can happen next to an actor and to everything below it. */
export function moves(scope: Scope): Move[] {
  if (!scope.model || scope.over === "stop") return []
  const own = scope.region
    ? []
    : takes(scope).map((type): Move => ({ scope, type, to: goals(scope, type) }))
  const { state } = scope.read()
  // Work with a key runs several times under one name, and the last one answers.
  const answers = new Map<string, Move>()
  for (const job of scope.running.values())
    for (const type of job.settled ? [] : repliesOf(job))
      if (scope.model.edges.some((edge) => edge.from === state && edge.event === type))
        answers.set(type, { scope, type, to: goals(scope, type), job })
  return [...own, ...answers.values(), ...[...scope.below].flatMap(moves)]
}
function repliesOf({ plan }: Running): string[] {
  const { event, done, fail, each } = plan as Partial<
    Record<"event" | "done" | "fail" | "each", string>
  >
  return [event, done, each, fail].filter((type) => type !== undefined)
}

/** Make a move in a copy. An event that the state does not take still arrives, and is ignored. */
export function make({ root, view }: Copy, { scope, type, job }: Move, data?: unknown) {
  begin()
  const at = scopeIn(root, scope)
  const node = at && branchOf(view, at)
  if (!node) return
  try {
    if (!job)
      return void branchOf(view, teller(at))!.send({ type, ...(data !== undefined && { data }) })
    const { plan } = job
    if (plan.kind === "timer") {
      const live = () =>
        [...at.running.values()].some((other) => other.plan === plan && !other.settled)
      const before = stepsOf(root).length
      // Timers that are due earlier fire on the way.
      while (live() && view.next !== undefined && !fired(root, { before, type: title(at, type) }))
        view.advance(view.next - view.now)
      return
    }
    const items = [...node.pending, ...node.streams].filter(({ name }) => name === plan.name)
    const { item } = items.at(-1) ?? {}
    const value = type.endsWith(".fail") ? (data ?? new Error("Simulated failure")) : data
    const one = type.endsWith(".fail") ? { id: item, cause: value } : { id: item, value }
    const batch = type.endsWith(".done") ? items.map(({ item }) => ({ id: item, value })) : one
    reply(node, { plan: plan as never, type, data: item === undefined ? value : batch })
  } catch {
    // The step is in the history with what it threw.
  }
}
const fired = (root: Scope, { before, type }: { before: number; type: string }) =>
  stepsOf(root)
    .slice(before)
    .some(({ event }) => event?.type === type)

/** The same actor in another copy. */
export function scopeIn(root: Scope, scope: Scope): Scope | undefined {
  if (inside(scope, root)) return scope
  if (!scope.above) return root
  const above = scopeIn(root, scope.above)
  return above && [...above.below].find((other) => label(other) === label(scope))
}
function branchOf(view: Branch, { above, name, id }: Scope): Branch | undefined {
  if (!above) return view
  const child = branchOf(view, above)?.children[name!]
  return child instanceof Map ? (child.get(id) as Branch) : (child as Branch | undefined)
}
