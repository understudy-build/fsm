import { type TimerPlan, type Outcome, type Context, reply, home } from "./activity.js"
import { expand } from "./graph.js"
import { manage } from "./lifetime.js"
import { message, bind, invalid, runtime } from "./model.js"
import { type Host, type Launcher, now, catchUp, schedule } from "./work.js"

type Delay = Pick<TimerPlan, "key" | "when" | "debounce"> & { ms: number }
function bindTimer(this: TimerPlan, { opts }: Host): Launcher {
  const { event, ms } = this
  return (_, { run, signal, send }) => {
    const clock = opts?.clock
    const at = now(clock)
    const fire = () => send(message(event))
    // Part of the delay can be over. A clock that moved back never adds any.
    const due = (run.due = Math.min(run.due ?? Infinity, at + ms!))
    if (due <= at) catchUp({ due, signal, fire }, clock)
    else schedule(due - at, { signal, clock, fire })
  }
}

export function delay(next: Outcome, spec: Delay) {
  const { ms } = spec
  if (!Number.isFinite(ms) || ms < 0) throw new RangeError(`Invalid delay: ${ms} ms`)
  return timer(next, { ...spec, [bind]: bindTimer })
}

export function timer(
  next: Outcome,
  spec: Pick<TimerPlan, typeof bind | "key" | "when" | "debounce" | "ms">,
) {
  if (next === undefined) invalid("Deadline needs a delay and a destination")
  return {
    kind: "timer",
    next,
    [expand](context: Context) {
      const { name, timers, scope } = context
      const event = name + ".after"
      reply(context, { event, choice: next })
      if (scope?.size) return
      timers.push(
        Object.freeze({
          ...home(context),
          name,
          kind: "timer",
          [runtime]: manage,
          onUnsubscribe: "cancel" as const,
          ...spec,
          event,
        }),
      )
    },
  }
}
