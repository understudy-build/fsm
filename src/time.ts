import {
  lifetime,
  timer,
  delay,
  type TimerPlan,
  type Timer,
  type Choice,
  type Outcome,
} from "./activity.js"
import { bind, message } from "./model.js"
import { schedule, type Runner } from "./work.js"

/** Restart on every accepted public input. Private replies leave the delay alone. */
export function debounce<S, const C extends Choice<S, void>>(ms: number, next: C): Timer<C, S>
export function debounce(ms: number, next: Outcome): unknown {
  return delay(next, { key: undefined, debounce: true, ms })
}

/** Fire once for each absolute timestamp, including overdue timestamps. */
export function deadline<S, const C extends Choice<S, void>>(
  at: (data: S) => number,
  next: C,
): Timer<C, S>
export function deadline(at: (data: unknown) => number, next: Outcome): unknown {
  function key(data: unknown) {
    const time = at(data)
    if (!Number.isFinite(time) || time < 0) throw new RangeError("Invalid deadline")
    return time
  }
  function bindDeadline(this: TimerPlan): Runner {
    const { event } = this
    return {
      ...lifetime(this),
      key: this.key,
      when: this.when,
      onUnsubscribe: "cancel",
      run(_, { parent: { clock }, signal, send, key }) {
        const target = key as number
        const now = () => clock?.now ?? Date.now()
        function arm() {
          schedule(Math.max(0, target - now()), {
            clock,
            signal,
            fire() {
              if (now() < target) arm()
              else send(message(event))
            },
          })
        }
        arm()
      },
    }
  }
  return timer(next, { key, [bind]: bindDeadline })
}
