import type { views } from "./view.js"
import { manage } from "./lifetime.js"
import { tagged, type Tagged } from "./model.js"
import type { Key } from "./actor.js"
import {
  configure,
  host,
  schedule,
  type Activity,
  type Launch,
  type Lifetime,
  type Runner,
  type Scope,
  type Setup,
  type Keyed,
  type Family,
  type Work,
  type Reply,
  type Watch,
  type Watches,
  type Groups,
  type Reconcile,
} from "./work.js"

type Worker = Work<Tagged, Tagged> | Activity<Tagged, Tagged>
type Run = ((...args: never[]) => unknown) & { [configure]?: { views: typeof views | undefined } }

// Only a named slot supplies a view store. Ordinary workers need no view runtime.
function named(job: Run | { run: Run }) {
  const run = typeof job === "function" ? job : job?.run
  return run?.[configure]?.views
}

function run(job: Worker, scope: Lifetime): Runner {
  const { run, key } = typeof job === "function" ? { run: job, key: undefined } : job
  return {
    ...scope,
    key,
    run(state, { signal, parent, current, send }: Launch) {
      function publish(input: Tagged | string) {
        if (!current()) return
        const event = tagged<Tagged>(input)
        if (
          parent.plans.some((plan) =>
            plan.kind === "task"
              ? event._tag === plan.done || event._tag === plan.fail
              : plan.kind === "timer"
                ? event._tag === plan.event
                : plan.replies.includes(event._tag),
          )
        )
          throw new TypeError(`"${event._tag}" belongs to another activity`)
        send(event)
      }
      const context: Scope<Tagged, Tagged> = {
        [host]: parent,
        signal,
        send: publish,
        get() {
          signal.throwIfAborted()
          if (!current()) throw new DOMException("Scope ended", "AbortError")
          return parent.get()
        },
        after: (ms, event) => schedule(ms, { signal, clock: parent.clock, fire: () => publish(event) }),
      }
      function settle(reply: Reply<Tagged>) {
        if (reply == null) return
        if (typeof reply === "function") {
          const cleanup = () => {
            try {
              const result: unknown = reply()
              if (result instanceof Promise) void result.catch(parent.report)
            } catch (cause) {
              parent.report(cause)
            }
          }
          if (signal.aborted) cleanup()
          else signal.addEventListener("abort", cleanup, { once: true })
        } else if (typeof reply === "string" || typeof reply._tag === "string") publish(reply)
      }
      const result = run(state, context)
      if (result !== null && typeof result === "object" && !("_tag" in result)) {
        if (typeof result.then === "function")
          void Promise.resolve(result)
            .then(settle, (cause) => {
              if (current()) parent.report(cause)
            })
            .catch(parent.report)
      } else settle(result)
    },
  }
}

/** Start the worker on each entry to its state. */
export function on<const W>(spec: W): Setup<W>
export function on(spec: Record<string, Worker>): Setup<Record<string, Worker>> {
  return {
    kind: "on",
    spec,
    manage,
    views: Object.values(spec).map(named).find(Boolean),
    install(model) {
      return Object.entries(this.spec).map(([state, job]) => {
        if (!model.states.includes(state)) throw new TypeError(`Unknown work state "${state}"`)
        return run(job, { state })
      })
    },
  }
}

type WatchesList = readonly (Activity<Tagged, Tagged> & { from: string[] })[]
/** Keep a scope across transitions within the supplied states. */
export function across<S extends Tagged, E extends Tagged, const G extends Groups<S>, const W>(
  spec: Watches<S, E, G> & W,
): Watch<S, E, G, W>
export function across(spec: WatchesList): Setup<WatchesList, "across"> {
  return {
    kind: "across",
    spec,
    manage,
    views: spec.map(named).find(Boolean),
    install(model) {
      return this.spec.map((job) => {
        const tags = new Set(job.from)
        if (!tags.size || [...tags].some((tag) => !model.states.includes(tag)))
          throw new TypeError("A watch needs a nonempty group of known states")
        return run(job, { keep: (tag) => tags.has(tag) })
      })
    },
  }
}

/** Reconcile each key independently and validate the whole selection before changing membership. */
export function keyed<S, E extends Tagged, const K extends Key, const W>(
  spec: Family<S, E, K> & W,
): Keyed<Family<S, E, K> & W>
export function keyed(spec: Family<Tagged, Tagged, Key>): Keyed<typeof spec> {
  return {
    spec,
    manage,
    views: named(spec.run),
    install(): Reconcile {
      const family = this.spec
      const members = new Map<Key, Runner>()
      let reconciled: Tagged | undefined
      return (state, leaving) => {
        if (state !== reconciled) {
          const ids = new Set(state && family.keys(state))
          for (const key of ids)
            if (typeof key !== "string" && typeof key !== "bigint" && !Number.isFinite(key))
              throw new TypeError("Work keys must be strings, finite numbers or bigints")
          reconciled = state
          for (const [key, job] of members)
            if (!ids.has(key)) {
              leaving?.push(job)
              members.delete(key)
            }
          for (const key of ids)
            if (!members.has(key))
              members.set(
                key,
                run((_, scope) => family.run(key, scope), { keep: () => true }),
              )
        }
        return members.values()
      }
    },
  }
}
