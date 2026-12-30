import * as fc from "fast-check"
import { it } from "vitest"

import { limit, runs } from "./budget.js"
import { commands, Rig, type Command } from "./rig.js"
import { swarm } from "./swarm.js"
import { specs } from "./work.js"

const region = specs({ nested: false })
const parent = (event: string): fc.WeightedArbitrary<Command> => ({
  weight: 2,
  arbitrary: fc.constant({ kind: "send", at: 0, event }),
})
const history = swarm([...commands, parent("again"), parent("flip")], (command) =>
  fc.array(command, { maxLength: 30, size: "max" }),
)

it(
  "regions move together, and each one runs, keeps and cancels its own work as documented",
  async () => {
    await fc.assert(
      fc.property(fc.record({ one: region, two: region }), history, async (pair, commands) => {
        const rig = new Rig(pair)
        rig.check()
        for (const next of commands) {
          await rig.run(next)
          rig.check()
        }
        rig.stop()
        await rig.outcomes()
      }),
      runs(700),
    )
  },
  limit,
)
