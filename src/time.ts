import { timer, delay, type TimerPlan, type Timer, type Choice, type Outcome } from "./activity.js"
import type { Late } from "./edge.js"
import { bind, message } from "./model.js"
import { catchUp, now, schedule, type Host, type Launcher } from "./work.js"

/** Restart on every accepted public input. Private replies leave the delay alone. */
export function debounce<S, const C extends Choice<S, void>>(ms: number, next: C): Timer<C, S>
export function debounce<T>(...late: Late): () => T
export function debounce(ms: number, next: Outcome): unknown {
  return delay(next, { key: undefined, debounce: true, ms })
}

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
