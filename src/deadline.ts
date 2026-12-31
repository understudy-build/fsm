import type { Choice, Outcome, TimerPlan } from "./activity.js"
import type { Timer } from "./after.js"
import type { Late } from "./edge.js"
import { message, bind } from "./model.js"
import { timer } from "./timer.js"
import { type Host, type Launcher, now, schedule, catchUp } from "./work.js"

/** Fire once for each absolute timestamp, including overdue timestamps. */
export function deadline<S, const C extends Choice<S, void>>(
  at: (data: S) => number,
  next: C,
): Timer<C, S>
export function deadline<T>(...late: Late): () => T
export function deadline(at: (data: unknown) => number, next: Outcome): unknown {
  function key(data: unknown) {
    const time = at(data)
    if (!Number.isFinite(time) || time < 0) throw new RangeError("Invalid deadline")
    // Negative zero has no place in JSON.
    return time + 0
  }
  function bindDeadline(this: TimerPlan, { opts }: Host): Launcher {
    const { event } = this
    return (_, { run, signal, send }) => {
      const clock = opts?.clock
      const due = (run.due = run.key as number)
      const fire = () => (now(clock) < due ? arm() : send(message(event)))
      function arm() {
        const left = due - now(clock)
        if (left > 0) schedule(left, { clock, signal, fire })
        else catchUp({ due, signal, fire }, clock)
      }
      arm()
    }
  }
  return timer(next, { key, [bind]: bindDeadline })
}
