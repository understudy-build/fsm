import type { TaskPlan } from "./activity.js"
import { ended } from "./journal.js"
import type { Change, Commit, Host, Job, Run } from "./lifetime.js"
import { blame, inputOf, takeSupply } from "./loan.js"
import { invalid, message, rawBrowser, type Event } from "./model.js"
import { survives, type Runs } from "./select.js"

declare const process: { env: { NODE_ENV?: string } }

/** What the scheduler lets work do that waits for something. */
type Scheduler = {
  readonly host: Host
  readonly each: (visit: (run: Run) => void) => void
  /** Whether the run still has to start, and may. */
  readonly pending: (run: Run) => boolean
  readonly launch: (run: Run) => void
  readonly deliver: (run: Run, event: Event) => void
}

/** Whether the state still means a call. Steps of one turn can correct what it was about before it starts. */
function stands(run: Run, { get, report }: Host) {
  const { asked, when } = run.plan
  if (!asked || !when) return true
  try {
    if (when(get().data)) return true
  } catch (cause) {
    report(cause)
  }
  run.done = true
  return false
}

/** Tell the machine that a call never started, unless it said that this does not matter. */
function miss(run: Run, { host, deliver }: Pick<Scheduler, "host" | "deliver">, why: string) {
  if (run.over || !stands(run, host)) return
  const { needs, fail, name } = run.plan as TaskPlan
  if (fail && needs && !needs.unavailable) {
    run.lost = true
    return deliver(run, message(fail, blame(run, { kind: "unavailable" })))
  }
  run.done = true
  if (needs && !needs.unavailable) host.report(new Error(`${why} "${name}"`))
}

/**
 * Start work that borrows. Demand comes from the run and availability from the supply. Work starts
 * where they meet, so neither side has to come first.
 */
export function lend(plans: readonly Job[], scheduler: Scheduler) {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const { host, each, pending, launch, deliver } = scheduler
  const { report, get, handles } = host
  const supplies = new Map(
    plans.flatMap(({ needs }) => (needs ? [[needs.name, takeSupply(host, needs.name)]] : [])),
  )
  // Follow a supply while any work needs it, including a watch waiting for its first loan.
  const following = new Map<string, () => void>()

  /** Delay user cleanup until all participants have committed. */
  function release(after?: (() => void)[]) {
    if (!following.size) return
    const held = new Set<string>()
    each(({ plan, held: loan, done }) => {
      if (plan.needs && !done && (loan || host.running())) held.add(plan.needs.name)
    })
    for (const [name, leave] of following) {
      if (held.has(name)) continue
      following.delete(name)
      if (after) after.push(leave)
      else leave()
    }
  }

  function listen(name: string) {
    if (following.has(name)) return
    // A supply can notify while it subscribes, and that can end all work.
    const early = () => {}
    following.set(name, early)
    try {
      const leave = supplies.get(name)!.subscribe(() => follow(name))
      if (following.get(name) === early) following.set(name, leave)
      else leave()
    } catch (cause) {
      if (following.get(name) === early) following.delete(name)
      throw cause
    }
  }

  function begin(run: Run) {
    const { name } = run.plan.needs!
    try {
      listen(name)
      const supply = supplies.get(name)!
      if (supply.settle) supply.settle((ok) => borrow(run, ok))
      else borrow(run, true)
    } catch (cause) {
      fail(run, cause)
    }
  }

  /** A state tries again after its next step. The moment of a call is over. */
  function fail(run: Run, cause: unknown) {
    if (run.plan.asked && !run.controller) run.done = true
    report(cause)
  }

  function publication(name: string, key: unknown) {
    const supply = supplies.get(name)!
    return supply.publication ? supply.publication(key) : supply.get(key)
  }

  function borrow(run: Run, ok: boolean) {
    if (!pending(run)) return
    const { plan } = run
    try {
      if (!stands(run, host)) return
      const { at, name } = plan.needs!
      const key = at?.(inputOf(run, get().data))
      const value = ok ? supplies.get(name)!.get(key) : undefined
      if (value === undefined) {
        // The state still wants its work later. A call is about this moment, so it never waits.
        if (!plan.asked) return
        // What was to be shown failed by itself. Nobody can act on the call now.
        if (!ok) return void (run.done = true)
        return miss(run, scheduler, `Nothing lends "${name}" to`)
      }
      run.held = { key, value, publication: publication(name, key) }
      run.opening = true
      launch(run)
    } catch (cause) {
      return fail(run, cause)
    } finally {
      if (run.done && !run.controller) release()
    }
    // What replaced the loan meanwhile waited, so that a service returns its cleanup first.
    run.opening = undefined
    check(run)
  }

  const holds = ({ plan, held }: Run) =>
    !held || Object.is(publication(plan.needs!.name, held.key), held.publication)

  function check(run: Run) {
    if (!run.over && !run.done && !run.opening && !holds(run)) lose(run)
  }

  function follow(name: string) {
    // A reply can replace the runs.
    const affected: Run[] = []
    each((run) => {
      if (run.plan.needs?.name === name) affected.push(run)
    })
    for (const run of affected) {
      if (run.held) check(run)
      else if (pending(run)) begin(run)
    }
  }

  function lose(run: Run) {
    const { plan, controller } = run
    // The next loan starts under a new controller, so nothing from this one can reply.
    run.controller = run.held = undefined
    // The cleanup can lend something else or send an event. Neither starts the run before it is done.
    run.lost = true
    if (!production) ended(handles, run, "stay")
    controller?.abort()
    if (run.over) return
    if (plan.kind === "watch" || plan.needs!.onLoss === "restart") {
      run.lost = undefined
      if (pending(run)) begin(run)
    } else if (plan.kind === "task") {
      if (plan.fail) return deliver(run, message(plan.fail, blame(run, { kind: "lost" })))
      run.done = true
      report(new Error(`"${plan.name}" lost "${plan.needs!.name}"`))
    }
  }
  return {
    begin,
    /** Whether a reply comes from something that was taken back. A run that ends with it hears of the loss. */
    gone(run: Run, stream: boolean | undefined) {
      if (holds(run)) return false
      if (!stream) check(run)
      return true
    },
    release,
  }
}

/**
 * Keep the calls of this visit that have not replied, and add those that the step starts. Returns what
 * the commit still has to do.
 */
export function call(
  next: Runs<Job, Run>,
  {
    plans,
    change,
    runs,
    scheduler,
  }: {
    readonly plans: readonly Job[]
    readonly change: Pick<Change, "state" | "starts"> & Parameters<typeof survives>[1]
    readonly runs: Runs<Job, Run> | undefined
    readonly scheduler: Pick<Scheduler, "host" | "deliver">
  },
): Commit | undefined {
  for (const plan of plans) {
    if (!plan.asked || !survives(plan, change)) continue
    const kept = [...(runs?.get(plan) ?? [])].filter(([, run]) => !run.done)
    if (kept.length) next.set(plan, new Map(kept))
  }
  for (const { name, input } of change.starts ?? []) {
    const plan = plans.find((plan) => plan.asked && plan.name === name)
    if (!plan?.from.has(change.state)) invalid(`"${change.state}" has no call "${name}"`)
    const key = plan.key?.(input)
    const family = new Map(next.get(plan))
    // Calls with one key are one intent, and the latest wins.
    family.delete(key)
    next.set(plan, family.set(key, { plan, key, input }))
  }
  if (scheduler.host.running()) return
  // Nobody runs the actor, and a call never waits for somebody who does.
  return (after) => {
    for (const [{ asked }, family] of next)
      if (asked)
        for (const run of family.values())
          if (!run.controller && !run.lost)
            after.push(() => miss(run, scheduler, "Nobody runs the actor of"))
  }
}
