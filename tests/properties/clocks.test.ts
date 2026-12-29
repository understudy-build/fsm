import * as fc from "fast-check"
import { expect, it } from "vitest"

import { deadline, debounce } from "../../src/activities.js"
import * as f from "../../src/index.js"
import { limit, runs } from "./budget.js"

/** The timers of a tab. The browser holds them back to a tick, and the user can set the clock. */
class Tab {
  /** Time since the page opened. It never jumps, and timers count it. */
  elapsed = 0
  private skew = 0
  private readonly timers = new Set<{ due: number; fire: () => void }>()
  constructor(readonly tick: number) {}
  /** The time of day. */
  get now() {
    return 1_000_000 + this.elapsed + this.skew
  }
  get pending() {
    return this.timers.size
  }
  schedule(ms: number, fire: () => void) {
    const timer = { due: Math.ceil((this.elapsed + ms) / this.tick) * this.tick, fire }
    this.timers.add(timer)
    return () => this.timers.delete(timer)
  }
  jump(ms: number) {
    this.skew += ms
  }
  wait(ms: number) {
    const end = this.elapsed + ms
    for (;;) {
      const next = [...this.timers].sort((a, b) => a.due - b.due)[0]
      if (!next || next.due > end) break
      this.timers.delete(next)
      this.elapsed = next.due
      next.fire()
    }
    this.elapsed = end
  }
}

type Fired = "expire" | "nap" | "quiet"
const add = (name: Fired) =>
  f.stay(({ fired }: { fired: readonly Fired[] }) => ({ fired: [...fired, name] }))
const ms = fc.integer({ min: 1, max: 5_000 })
const step = fc.oneof(
  fc.record({ kind: fc.constant("wait" as const), ms }),
  fc.record({ kind: fc.constant("jump" as const), ms: fc.integer({ min: -5_000, max: 5_000 }) }),
  fc.record({ kind: fc.constant("edit" as const) }),
)

it(
  "timers keep their promises in a throttled tab whose clock jumps",
  async () => {
    await fc.assert(
      fc.property(
        fc.record({ tick: fc.constantFrom(1, 4, 1_000, 60_000), expire: ms, nap: ms, quiet: ms }),
        fc.array(step, { maxLength: 20 }),
        ({ tick, ...delays }, steps) => {
          const tab = new Tab(tick)
          const at = tab.now + delays.expire
          const model = f.machine(
            { state: "open", data: { fired: [] } },
            {
              open: f.on(f.data<{ fired: readonly Fired[] }>, {
                edit: f.stay((data) => data),
                expire: deadline(() => at, add("expire")),
                nap: f.after(delays.nap, add("nap")),
                quiet: debounce(delays.quiet, add("quiet")),
              }),
            },
          )
          const app = f.actor(model, { clock: tab })
          const fires: { name: Fired; now: number; elapsed: number; edited: number }[] = []
          let edited = 0
          app.subscribe(({ data: { fired } }) => {
            if (fired.length > fires.length)
              fires.push({ name: fired.at(-1)!, now: tab.now, elapsed: tab.elapsed, edited })
          })
          for (const next of steps) {
            if (next.kind === "wait") tab.wait(next.ms)
            else if (next.kind === "jump") tab.jump(next.ms)
            else {
              app.view.send.edit()
              edited = tab.elapsed
            }
          }
          // The clock can be set back many times, and every wait for the deadline starts from there.
          tab.wait(20 * 5_000 + 3 * 60_000)
          const of = (name: Fired) => fires.filter((fire) => fire.name === name)
          /** When the tab lets a timer run. */
          const due = (elapsed: number) => Math.ceil(elapsed / tick) * tick
          expect(of("expire")).toHaveLength(1)
          expect(of("expire")[0]!.now).toBeGreaterThanOrEqual(at)
          expect(of("nap").map(({ elapsed }) => elapsed)).toEqual([due(delays.nap)])
          expect(of("quiet").at(-1)!.edited).toBe(edited)
          for (const fire of of("quiet")) expect(fire.elapsed).toBe(due(fire.edited + delays.quiet))
          expect(tab.pending).toBe(0)
          app.stop()
        },
      ),
      runs(500),
    )
  },
  limit,
)
