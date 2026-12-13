import type { Clock } from "./work.js"

export interface VirtualClock extends Clock {
  readonly advance: (ms: number) => void
  readonly pending: number
}

/** Move only this actor's time. Equal deadlines fire in the order they were registered. */
export function virtualClock(): VirtualClock {
  type Timer = { readonly due: number; readonly fire: () => void }
  const timers = new Set<Timer>()
  let now = 0

  function deadline(ms: number) {
    if (ms < 0 || !Number.isFinite(now + ms)) throw new RangeError("Invalid clock interval")
    return now + ms
  }

  return {
    schedule(ms, fire) {
      const timer = { due: deadline(ms), fire }
      timers.add(timer)
      return () => timers.delete(timer)
    },
    get pending() {
      return timers.size
    },
    advance(ms) {
      const end = deadline(ms)
      for (let count = 0; ; count++) {
        let next: Timer | undefined
        for (const timer of timers) {
          if (timer.due <= end && (!next || timer.due < next.due)) next = timer
        }
        if (!next) break
        if (count === 10_000) throw new RangeError("Too many timers in one advance")
        timers.delete(next)
        now = next.due
        next.fire()
      }
      now = end
    },
  }
}
