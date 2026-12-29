import { kinds, type Kind, type Services, type Trip } from "./spec.js"

export function create({ reserve, release }: Services): Trip {
  let state: ReturnType<Trip["see"]>["state"] = "idle"
  let stopped = false
  let stop = new AbortController()
  const pending = new Set<Kind>()
  const held = new Map<string, "held" | "releasing" | "stuck">()

  function finish() {
    if (state === "cancelling" && !pending.size && !held.size) state = "cancelled"
  }
  function undo(reference: string) {
    held.set(reference, "releasing")
    release(reference).then(
      () => {
        if (stopped) return
        held.delete(reference)
        finish()
      },
      () => {
        if (!stopped) held.set(reference, "stuck")
      },
    )
  }
  function cancel() {
    state = "cancelling"
    stop.abort()
    for (const reference of held.keys()) undo(reference)
    finish()
  }

  return {
    book() {
      if (state !== "idle" && state !== "cancelled") return
      state = "booking"
      stop = new AbortController()
      for (const kind of kinds) {
        pending.add(kind)
        reserve(kind, stop.signal).then(
          (reference) => {
            if (stopped) return
            pending.delete(kind)
            held.set(reference, "held")
            // The provider can accept after the trip was cancelled.
            if (state === "cancelling") undo(reference)
            else if (!pending.size) state = "booked"
          },
          () => {
            if (stopped) return
            pending.delete(kind)
            if (state === "booking") cancel()
            finish()
          },
        )
      }
    },
    cancel() {
      if (state === "booking" || state === "booked") cancel()
    },
    retry() {
      for (const [reference, status] of held) if (status === "stuck") undo(reference)
    },
    see: () => ({ state, held: [...held.keys()].sort() }),
    stop() {
      stopped = true
      stop.abort()
    },
  }
}
