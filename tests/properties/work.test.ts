import * as fc from "fast-check"
import { expect, it } from "vitest"

import { simulate } from "../../src/verify.js"
import { limit, runs } from "./budget.js"
import { commands, members, Rig, settled, shape, type Handles } from "./rig.js"
import { swarm } from "./swarm.js"
import { build, specs, World, type Tree } from "./work.js"

const history = swarm(commands, (command) => fc.array(command, { maxLength: 30, size: "max" }))

it(
  "an actor runs, keeps and cancels the work of any machine as documented",
  async () => {
    await fc.assert(
      fc.property(specs({ nested: true }), history, async (spec, commands) => {
        const rig = new Rig(spec)
        rig.check()
        for (const next of commands) {
          await rig.run(next)
          rig.check()
        }
        rig.stop()
        await rig.outcomes()
      }),
      runs(1_000),
    )
  },
  limit,
)

type Pending = {
  readonly name: string
  readonly input: { n: number }
  readonly signal: AbortSignal
  readonly resolve: (value: { n: number }) => boolean
  readonly reject: (error: unknown) => boolean
}
type Node = {
  readonly get: () => Tree
  readonly children: Record<string, Node | ReadonlyMap<string, Node>>
  readonly pending: readonly Pending[]
  readonly send: (event: string) => void
}
type Simulation = Node & {
  readonly next: number | undefined
  readonly trace: readonly never[]
  readonly advance: (ms: number) => void
  readonly pause: () => void
  readonly resume: () => void
}

function nodes(node: Node, path = ""): Map<string, Node> {
  const found = new Map([[path, node]])
  for (const [name, item] of members(node.children as unknown as Handles))
    for (const entry of nodes(item as unknown as Node, path + name)) found.set(...entry)
  return found
}

it(
  "a simulation takes the same steps as documented, and so does its replayed trace",
  async () => {
    await fc.assert(
      fc.property(specs({ nested: true }), history, (spec, commands) => {
        const model = build(spec) as never
        const world = new World(spec)
        const sim = simulate(model) as unknown as Simulation
        const read = (found: Simulation) => ({
          tree: shape(found as never),
          next: found.next,
          pending: [...nodes(found)].flatMap(([path, { pending }]) =>
            pending.map(({ name, input }) => `${path}${name} ${input.n}`),
          ),
        })
        for (const next of commands) {
          if (next.kind === "send") {
            const sessions = [...world.root.open()]
            const session = sessions[next.at % sessions.length]!
            nodes(sim).get(session.path)!.send(next.event)
            session.attempt(next.event)
          } else if (next.kind === "settle") {
            const pending = [...world.pending.values()]
            const found = pending[next.at % pending.length]
            if (!found) continue
            const { path, node } = [...nodes(sim)]
              .map(([at, item]) => ({ path: at, node: item }))
              .find(({ path: at, node: item }) =>
                item.pending.some(({ name }) => at + name === found.path),
              )!
            const job = node.pending.find(({ name }) => path + name === found.path)!
            if (next.value === "error") job.reject(Error("down"))
            else job.resolve({ n: next.value })
            found.settle(settled(next.value))
          } else if (next.kind === "advance") {
            sim.advance(next.ms)
            world.advance(next.ms)
          } else if (next.kind === "pause" && world.running) {
            sim.pause()
            world.pause()
          } else if (next.kind === "resume" && !world.running) {
            sim.resume()
            world.resume()
          }
          const now = read(sim)
          expect(now.tree).toEqual(world.root.tree())
          expect(now.next).toBe(world.next)
          expect(now.pending.toSorted()).toEqual(
            [...world.pending.values()].map(({ path, n }) => `${path} ${n}`).toSorted(),
          )
        }
        expect(read(simulate(model, sim.trace) as unknown as Simulation)).toEqual(read(sim))
      }),
      runs(1_000),
    )
  },
  limit,
)
