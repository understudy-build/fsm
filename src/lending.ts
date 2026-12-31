import { request, select, bindTask, implementation } from "./activity.js"
import { ask, bindCall, line, type Ask, type Asked } from "./call.js"
import { ended } from "./journal.js"
import type { Job, Run } from "./lifetime.js"
import { takeSupply } from "./loan.js"
import { bind, invalid, message, rawBrowser } from "./model.js"
import { jobs } from "./tree.js"
import { bindWatch, stream } from "./watch.js"
import type { Binding, Commit, Host, Launch, Scheduler, Launcher } from "./work.js"

declare const process: { env: { NODE_ENV?: string } }

/** What a job borrows, and which one when several share the name. */
export type Need = {
  readonly name: string
  readonly at?: ((input: unknown) => unknown) | undefined
  /** Whether the state still means a call that is about to start. */
  readonly when?: ((data: unknown) => boolean) | undefined
  /** What losing it does to a request in flight. A watch always starts again. */
  readonly onLoss?: "fail" | "restart" | undefined
  /** Whether a call that finds nothing is dropped without a failure. */
  readonly unavailable?: "ignore" | undefined
}
type Work = (value: unknown, scope: object) => unknown
type Loan = {
  readonly value: unknown
  /** Whether what was lent is still the same. */
  readonly holds: () => boolean
  /** Its service has not returned yet, so a loss waits. */
  opening: boolean
  /** The service returned its result at once. That has happened, whatever became of the loan. */
  kept: boolean
}
type Borrowed = Exclude<Job, { kind: "timer" }>
type Link = ReturnType<typeof connect>
/** What each actor follows, by name. */
const links = new WeakMap<object, Map<string, Link>>()

function linkOf(name: string, binding: Binding) {
  const { host } = binding
  const known = links.get(host.handles) ?? new Map<string, Link>()
  links.set(host.handles, known)
  const link = known.get(name) ?? connect(name, binding)
  known.set(name, link)
  return link
}

const inputOf = ({ plan, key }: Run, data: unknown) =>
  plan.asked
    ? (key as Ask).input
    : (plan as Borrowed).input === undefined
      ? data
      : select(data, (plan as Borrowed).input!)

/** Steps of one turn can correct what a call was about before it starts. */
function stands(run: Run, { get }: Host) {
  const { when } = run.plan.needs!
  if (!when || when(get().data)) return true
  run.done = true
  return false
}
/** Tell the machine what became of the run, or the owner when no route does. */
function tell(
  run: Run,
  {
    kind,
    why,
    host,
    replies,
  }: Pick<Scheduler, "replies"> & {
    kind: "lost" | "unavailable"
    why: string
    host: Host
  },
) {
  const { asked, fail } = run.plan as Borrowed
  if (fail) {
    const fault = { kind, ...(asked && { input: (run.key as Ask).input }) }
    return replies(run)(message(fail, fault))
  }
  run.done = true
  host.report(new Error(why))
}
function miss(
  run: Run,
  { why, ...rest }: Pick<Scheduler, "replies"> & { why: string; host: Host },
) {
  if (run.plan.needs!.unavailable) return void (run.done = true)
  // It never starts, though its failure can wait for its turn.
  run.controller = new AbortController()
  tell(run, { ...rest, kind: "unavailable", why: `${why} "${run.plan.name}"` })
}

/**
 * Follow one supply for all the work of an actor that needs it. Demand comes from the runs and
 * availability from the supply. Work starts where they meet, so neither side has to come first.
 */
function connect(name: string, { host, scheduler: { begin, replies } }: Binding) {
  const production = (rawBrowser ? "production" : process.env.NODE_ENV) === "production"
  const { report, get, handles, running } = host
  const supply = takeSupply(host, name)
  const loans = new WeakMap<Run, Loan>()
  let leave: (() => void) | undefined
  // What `settle` said, for the run that it lets begin.
  let landed: boolean | undefined

  const publication = (key: unknown) =>
    supply.publication ? supply.publication(key) : supply.get(key)

  /** In the order in which they start. */
  function borrowers() {
    const found: Run[] = []
    handles[jobs]!.each((run) => {
      if (run.plan.needs?.name === name) found.push(run)
    })
    return found
  }

  function follow() {
    // A supply can notify while it subscribes, and that can end all work.
    const early = () => {}
    leave = early
    try {
      const unsubscribe = supply.subscribe(() => {
        for (const run of borrowers())
          if (loans.has(run)) check(run)
          else begin(run)
      })
      if (leave === early) leave = unsubscribe
      else unsubscribe()
    } catch (cause) {
      if (leave === early) leave = undefined
      throw cause
    }
  }

  /** Whether there is something to start on now. */
  function lend(run: Run, ok = true) {
    if (!stands(run, host)) return false
    const { asked, needs } = run.plan
    const key = needs!.at?.(inputOf(run, get().data))
    const value = ok ? supply.get(key) : undefined
    if (value !== undefined) {
      const lent = publication(key)
      const holds = () => Object.is(publication(key), lent)
      loans.set(run, { value, holds, opening: true, kept: false })
      return true
    }
    // The state still wants its work later. A call is about this moment, so it never waits.
    if (!asked) return false
    // What was to be shown failed by itself. Nobody can act on the call now.
    if (!ok) run.done = true
    else miss(run, { host, replies, why: `Nothing lends "${name}" to` })
    return false
  }

  /** End the loan of a run, unless what was lent is still there. */
  function check(run: Run) {
    const loan = loans.get(run)
    if (!loan || loan.opening || loan.kept || run.over || run.done || loan.holds()) return
    const { plan } = run
    loans.delete(run)
    if (!production) ended(handles, run, "stay")
    // The cleanup can lend something else or send an event. Neither starts the run before it is done,
    // since it still has its controller.
    run.lost = true
    run.controller!.abort()
    run.lost = undefined
    if (run.over) return
    if (plan.kind === "watch" || plan.needs!.onLoss === "restart") {
      run.controller = undefined
      begin(run)
    } else {
      tell(run, { host, replies, kind: "lost", why: `"${plan.name}" lost "${name}"` })
      // Without a failure route there is no commit to release the subscription.
      if (run.done) release()
    }
  }

  /** Stop following once nothing needs the supply. */
  function release(after?: (() => void)[]) {
    if (!leave || borrowers().some((run) => !run.done && (loans.has(run) || running()))) return
    // Delay user cleanup until all participants have committed.
    const unsubscribe = leave
    leave = undefined
    if (after) after.push(unsubscribe)
    else unsubscribe()
  }

  return {
    loans,
    check,
    release,
    hold(run: Run) {
      if (run.plan.asked) run.interrupt = release
      // What this run does can start another, which has to ask `settle` for itself.
      const ok = landed
      landed = undefined
      try {
        if (!leave) {
          follow()
          // Whatever the supply did meanwhile, the scheduler looks again.
          landed = ok
          begin(run)
          landed = undefined
        } else if (ok === undefined && supply.settle)
          supply.settle((ok) => {
            landed = ok
            begin(run)
            landed = undefined
          })
        else if (lend(run, ok)) return false
      } catch (cause) {
        // A state tries again after its next step. The moment of a call is over.
        if (run.plan.asked) run.done = true
        report(cause)
      }
      if (run.done) release()
      return true
    },
  }
}

/**
 * Let an ordinary job run only on what its owner lends. The scheduler sees a run that starts when
 * something is there. Each loan gives it another controller, and the replies of an earlier one are stale.
 */
function borrow<P extends Borrowed>(
  start: (this: P, host: Host, scheduler: Scheduler) => Launcher,
  { work, order }: { work: Work; order?: typeof line },
): Job[typeof bind] {
  return function (this: P, host, scheduler) {
    const { name, asked, kind, needs, fail } = this
    const { report, opts } = host
    const link = linkOf(needs!.name, { host, scheduler })
    const { loans, check, release } = link

    const launch = (data: unknown, given: Launch) => {
      const { run, signal } = given
      const loan = loans.get(run)!
      // An active write outlives an interrupted turn. A queued reply does not.
      if (asked) run.interrupt = undefined
      function stale(stream?: true) {
        if (loans.get(run) !== loan) return true
        if (loan.kept || loan.holds()) return false
        // A final answer can go stale between enqueue and acceptance, before the supply notifies.
        if (!stream) check(run)
        return true
      }
      const send = scheduler.replies(run, stale)
      // Without a route for it, a failure goes to `onError`.
      const complain = (cause: unknown) => {
        if (!run.over && !signal.aborted) report(cause)
      }
      const own = kind === "watch" && !fail && { fail: complain }
      const service = {
        [name]: (input: unknown, scope: object) =>
          work(loan.value, Object.assign(scope, { input, ...own })),
      }
      // An ordinary runner finds its service where any other does.
      const lent = { ...host, opts: { ...opts, tasks: service, watch: service } }
      try {
        start.call(
          this,
          lent,
          scheduler,
        )(data, {
          ...given,
          send(event, stream) {
            if (loan.opening && !stream) loan.kept = true
            if (!run.over && stale(stream)) return
            if (asked && !stream) run.interrupt = release
            const refused = kind === "task" && !asked && event.type === fail
            send(refused ? message(fail, { kind: "failed", cause: event.data }) : event, stream)
          },
          end: () => release(),
        })
      } finally {
        loan.opening = false
        // What replaced the loan meanwhile waited, so that a service returns its cleanup first.
        check(run)
      }
    }

    return Object.assign(launch, {
      hold: link.hold,
      committed: (commit: Commit) => {
        release(commit.after)
        order?.({ plan: this, host, scheduler }, commit)
      },
    })
  }
}
/** Give up on a call that nobody can start. */
const giveUp: Asked = (run, { host, scheduler: { replies } }) => {
  try {
    if (stands(run, host)) miss(run, { host, replies, why: "Nobody runs the actor of" })
  } catch (cause) {
    run.done = true
    host.report(cause)
  }
}

type Spec = Omit<Need, "name"> & {
  readonly key?: (data: unknown) => unknown
  readonly input?: string
}
/** Work whose declaration has no key starts over with another input, or on another loan. */
const keyed = (spec: Spec) => ({
  ...spec,
  key: spec.key ?? (spec.input === undefined ? spec.at : undefined),
})
function working(work: unknown) {
  if (typeof work !== "function") invalid("Borrowed work needs a function")
  return work as Work
}

// Each operation stands alone, so a bundle takes only the runners of those that it names.
export function watches(name: string) {
  return (work: unknown, spec: Spec): unknown =>
    stream(keyed(spec), {
      needs: { name, at: spec.at },
      [bind]: borrow(bindWatch, { work: working(work) }),
    })
}

export function runs(name: string) {
  return (work: unknown, spec: Spec): unknown => {
    const { at, onLoss = "fail" } = spec
    // A write that cannot be retried must finish, even when nobody looks.
    const onUnsubscribe = onLoss === "fail" ? "finish" : "cancel"
    return request(
      { ...keyed(spec), onUnsubscribe },
      {
        bind: borrow(bindTask, { work: working(work) }),
        service: { needs: { name, at, onLoss }, [implementation]: work },
      },
    )
  }
}

export function calls(name: string) {
  return (work: unknown, spec: Spec = {}): unknown => {
    const { at, when, unavailable } = spec
    return ask(work, {
      spec,
      binding: {
        needs: { name, at, when, unavailable },
        asked: giveUp,
        [bind]: borrow(bindCall, { work: working(work), order: line }),
      },
    })
  }
}
