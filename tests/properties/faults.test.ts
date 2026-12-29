import * as fc from "fast-check"
import { expect, it } from "vitest"

import { limit, runs } from "./budget.js"
import { commands, Rig, type Command } from "./rig.js"
import { swarm } from "./swarm.js"
import { specs } from "./work.js"

class Fault extends Error {}

/** A command, which callback throws while it runs, and whether to run it again after that. */
const history = swarm(commands, (next) =>
  fc.array(fc.record({ next, fault: fc.option(fc.nat(6), { freq: 2 }), again: fc.boolean() }), {
    maxLength: 30,
    size: "max",
  }),
)

it(
  "a callback that throws undoes its send, reaches the caller or onError once, and leaks nothing",
  async () => {
    await fc.assert(
      fc.property(specs({ nested: true }), history, async (spec, commands) => {
        let left: number | undefined
        let thrown = 0
        let reported = 0
        const rig = new Rig(spec, {
          strike: () => {
            if (left === undefined || left-- > 0) return
            left = undefined
            thrown++
            throw new Fault()
          },
          onError: (cause) => {
            if (cause instanceof Fault) reported++
          },
        })
        const run = async (next: Command) => {
          try {
            await rig.run(next)
            return true
          } catch (cause) {
            if (!(cause instanceof Fault)) throw cause
            return false
          }
        }
        for (const { next, fault, again } of commands) {
          left = fault ?? undefined
          const caught = !(await run(next))
          left = undefined
          expect(reported + Number(caught)).toBe(thrown)
          // The interpreter does not model a reply or a timer that fails, so the comparison ends there.
          if (reported) {
            rig.poke()
            break
          }
          rig.check()
          if (!caught) continue
          thrown = 0
          if (!again) continue
          expect(await run(next)).toBe(true)
          rig.check()
        }
        rig.stop()
        expect(reported).toBeLessThanOrEqual(1)
      }),
      runs(1_000),
    )
  },
  limit,
)
