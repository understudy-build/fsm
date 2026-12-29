import { Rules, type Call, type Pick, type Reply, type World } from "../judge.js"
import { kinds, type Services, type Trip } from "./spec.js"

class TripRules extends Rules<Trip> {
  state: ReturnType<Trip["see"]>["state"] = "idle"
  pending = new Set<Call>()
  held = new Set<string>()
  stuck = new Set<string>()
  view = () => ({ state: this.state, held: [...this.held].sort() })
  release(reference: string) {
    this.stuck.delete(reference)
    this.start("release", reference).live = "either"
  }
  undo() {
    this.state = "cancelling"
    for (const call of this.pending) call.live = "either"
    for (const reference of this.held) this.release(reference)
    this.finish()
  }
  finish() {
    if (this.state === "cancelling" && !this.pending.size && !this.held.size)
      this.state = "cancelled"
  }
  book = (app: Trip) => {
    app.book()
    if (this.state === "idle" || this.state === "cancelled") {
      this.state = "booking"
      for (const kind of kinds) this.pending.add(this.start("reserve", kind))
    }
    return "book"
  }
  moves = [
    this.book,
    this.book,
    (app: Trip) => {
      app.cancel()
      if (this.state === "booking" || this.state === "booked") this.undo()
      return "cancel"
    },
    (app: Trip) => {
      app.retry()
      for (const reference of this.stuck) this.release(reference)
      return "retry"
    },
  ]
  override reply = (call: Call, pick: Pick): Reply => ({
    ok: pick([true, true, true, false]),
    value:
      call.name === "reserve" ? `${String(call.input)} ${this.calls.indexOf(call)}` : undefined,
  })
  settled(call: Call, { ok, value }: Reply) {
    if (call.name === "release") {
      if (ok) this.held.delete(call.input as string)
      else this.stuck.add(call.input as string)
    } else {
      this.pending.delete(call)
      if (ok) {
        this.held.add(value as string)
        if (this.state === "cancelling") this.release(value as string)
        else if (!this.pending.size) this.state = "booked"
      } else if (this.state === "booking") this.undo()
    }
    this.finish()
  }
}
export const rules = () => new TripRules()
export const services = (world: World): Services => ({
  reserve: (kind, signal) => world.ask("reserve", kind, { signal }),
  release: (reference) => world.ask("release", reference),
})
