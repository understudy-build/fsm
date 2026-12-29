import type { Clock } from "./clock.js"

/** XState reads timers through `setTimeout` and `clearTimeout`. */
export function xstateClock(clock: Clock) {
  const timers = new Map<number, () => void>()
  let last = 0
  return {
    setTimeout(fire: (...args: unknown[]) => void, ms: number) {
      const id = ++last
      timers.set(id, clock.schedule(ms, fire))
      return id
    },
    clearTimeout(id: number) {
      timers.get(id)?.()
      timers.delete(id)
    },
  }
}
