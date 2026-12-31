import { type Outcome, type CallPlan, type Context, reply, home } from "./activity.js"
import { expand } from "./graph.js"
import { idOf } from "./id.js"
import { settled } from "./journal.js"
import { type Run, type Job, manage } from "./lifetime.js"
import { rawBrowser, message, bind, invalid, runtime } from "./model.js"
import { invoke, implementation, takeTask } from "./service.js"
import type { Start } from "./start.js"
import type { Binding, Commit, Host, Scheduler, Launcher, Launch } from "./work.js"

declare const process: { env: { NODE_ENV?: string } }

/** One request of a step for a call. Each is another object, so it is the key of its own run. */
export type Ask = {
  /** Asks with one key are one intent. */
  readonly key: unknown
  readonly input: unknown
  /** All that its step asked for, unless the call went on already. It then keeps its place. */
  readonly among: readonly Start[] | undefined
}
type CallSpec = {
  readonly key?: (input: unknown) => unknown
  readonly done?: Outcome
  readonly fail?: Outcome
}

/** Give up on a call that nobody can start, because nobody runs the actor. It never waits for that. */
export type Asked = (run: Run, binding: Binding) => void

/**
 * Calls start after the work of their state, and those of one step in the order of that step. The
 * scheduler tells each declaration of a commit in turn, so each only has to take its place at the end.
 */
export function line(binding: Binding & { plan: Job }, { after, runs, starts = [] }: Commit) {
  function last(plan: Job) {
    const family = runs.get(plan)
    if (family && runs.delete(plan)) runs.set(plan, family)
  }
  last(binding.plan)
  for (const name of new Set(starts.map(({ name }) => name))) {
    const [call, family] = [...runs].find(([{ asked, name: own }]) => asked && own === name) ?? []
    if (call && [...family!.keys()].every((ask) => (ask as Ask).among === starts)) last(call)
  }
  if (binding.host.running()) return
  // Every declaration lists the calls of all, since only the last one knows their order.
  after.push(() => {
    for (const [{ asked }, family] of runs)
      if (asked)
        for (const run of family.values())
          if (!run.over && !run.done && !run.controller) asked(run, binding)
  })
}

export const bindCall = function (this: CallPlan, host: Host, scheduler: Scheduler): Launcher {
  const { control, report, handles } = host
  const { name, done, fail } = this
  const service = control ? undefined : takeTask(host, this)
  function launch(_: unknown, { run, signal, send, end }: Launch) {
    const { input } = run.key as Ask
    function spend() {
      if (signal.aborted) return
      run.done = true
      if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") settled(handles, run)
      end?.()
    }
    const resolve = (value: unknown) => (done ? send(message(done, value)) : spend())
    function reject(cause: unknown) {
      if (fail) return send(message(fail, { kind: "failed", cause, input }))
      if (signal.aborted) return
      spend()
      report(cause)
    }
    if (control) return control.task({ name, input, signal, resolve, reject })
    let value: unknown
    let later: boolean
    try {
      const scope = {
        signal,
        get runId() {
          return idOf(run)
        },
      }
      value = (service as (input: unknown, scope: object) => unknown)(input, scope)
      later = typeof (value as PromiseLike<unknown> | null)?.then === "function"
    } catch (cause) {
      return reject(cause)
    }
    if (later) void invoke(() => value, resolve, reject).catch(report)
    // Without a promise it has happened, so nothing can come between.
    else resolve(value)
  }
  return Object.assign(launch, {
    committed: (commit: Commit) => line({ plan: this, host, scheduler }, commit),
  })
}

/** Declare work that a step starts with `f.start`. */
export function ask(
  run: unknown,
  {
    spec = {},
    binding = {
      [bind]: bindCall,
      asked: (run) => void (run.done = true),
    },
  }: { spec?: unknown; binding?: Pick<CallPlan, typeof bind | "needs" | "asked"> },
) {
  if (typeof run !== "function") invalid("A call needs a function")
  return {
    kind: "call",
    spec,
    [expand](context: Context) {
      const { name, scope, jobs } = context
      const { key, done, fail } = spec as CallSpec
      if (done !== undefined) reply(context, { event: name + ".done", carries: true, choice: done })
      if (fail !== undefined)
        reply(context, { event: name + ".fail", carries: false, choice: fail })
      if (scope?.size) return
      jobs.push(
        Object.freeze({
          ...home(context),
          // Keep the calls of this visit that have not replied, and add those that the step starts.
          items(_, { starts = [], prior }) {
            const asks = new Map<unknown, Ask>()
            for (const [ask, run] of (prior ?? []) as Iterable<[Ask, Run]>)
              if (!run.done) asks.set(ask.key, ask)
            const among = asks.size ? undefined : starts
            for (const start of starts) {
              if (start.name !== name) continue
              const { input } = start
              const intent = key?.(input)
              // The latest wins, and takes its place among the latest.
              asks.delete(intent)
              asks.set(intent, { key: intent, input, among })
            }
            return [...asks.values()]
          },
          name,
          kind: "task",
          ...binding,
          [runtime]: manage,
          [implementation]: run,
          key,
          done: done === undefined ? undefined : name + ".done",
          fail: fail === undefined ? undefined : name + ".fail",
          onUnsubscribe: "cancel",
        } satisfies CallPlan),
      )
    },
  }
}
