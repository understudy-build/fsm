import * as fc from "fast-check"
import { expect, it } from "vitest"
import { z } from "zod"

import { parallel } from "../../src/compose.js"
import * as f from "../../src/index.js"
import { snapshot } from "../../src/persist.js"
import { interleave, replay, verify } from "../../src/verify.js"
import { at } from "../record.js"
import { limit, runs } from "./budget.js"
import { build, expected, specs, start, type Place } from "./machines.js"

const states = ["a", "b", "c", "d"]
const events = ["w", "x", "y", "z"]
const machines = specs({ states, events })
const sends = fc.array(fc.constantFrom(...events), { maxLength: 30 })

it(
  "steps, sends and restored snapshots follow the description of any machine",
  async () => {
    await fc.assert(
      fc.property(machines, sends, (spec, sent) => {
        const model = build(spec)
        const data = z.strictObject({ n: z.number() })
        const codec = snapshot(model, {
          states: Object.fromEntries(states.map((state) => [state, data])),
        } as never)
        const app = f.actor(model as never) as unknown as f.ActorOf<typeof model>
        let place = start(spec)
        for (const type of sent) {
          const [outcome, next] = expected(spec, place, type)
          const stored = codec.save(place as never)
          const restored = codec.restore((stored as { value: string }).value)
          if (restored.status !== "ok") throw new Error(restored.status)
          expect(app.can(type)).toBe(outcome.status === "accepted")
          expect(app.attempt(type)).toMatchObject(outcome)
          for (const source of [place, restored.value as Place]) {
            const step = model.attempt(source, { type })
            expect(step).toMatchObject(outcome)
            if (step.status === "accepted") expect(at(step)).toEqual(next)
          }
          expect(app.get()).toEqual(next)
          place = next
        }
        app.stop()
      }),
      runs(100),
    )
  },
  limit,
)

it(
  "verify reaches exactly the places that the description reaches, and each trace replays",
  async () => {
    await fc.assert(
      fc.property(machines, (spec) => {
        const key = ({ state, data }: Place) => `${state}${data.n}`
        const seen = new Map([[key(start(spec)), start(spec)]])
        const edges = new Set<string>()
        // A Map visits the entries that are added while it is read.
        for (const place of seen.values()) {
          for (const event of events) {
            const [{ status }, next] = expected(spec, place, event)
            if (status !== "accepted") continue
            edges.add(`${place.state} ${event} ${next.state}`)
            seen.set(key(next), next)
          }
        }
        const model = build(spec)
        const report = verify(model as never, { events: events as never })
        expect(report).toMatchObject({ status: "checked", states: seen.size })
        const covered = report.covered as unknown as {
          from: string
          event: string
          to: string
          trace: never
        }[]
        expect(new Set(covered.map(({ from, event, to }) => `${from} ${event} ${to}`))).toEqual(
          edges,
        )
        for (const { to, trace } of covered)
          expect(replay(model as never, trace).at(-1)?.step).toMatchObject({ state: to })
      }),
      runs(100),
    )
  },
  limit,
)

it(
  "regions behave as separate machines, and a shared event reaches each of them",
  async () => {
    const left = specs({ states, events: ["x", "y", "both"] })
    const right = specs({ states, events: ["w", "z", "both"] })
    const sent = fc.array(fc.constantFrom("w", "x", "y", "z", "both"), { maxLength: 30 })
    await fc.assert(
      fc.property(left, right, sent, (one, two, types) => {
        const members = { one: build(one), two: build(two) }
        const app = f.actor(
          f.machine("on", { on: parallel(members as never) } as never) as never,
        ) as unknown as f.ActorOf<typeof members.one>
        let [first, second] = [start(one), start(two)]
        for (const type of types) {
          const [a, nextFirst] = expected(one, first, type)
          const [b, nextSecond] = expected(two, second, type)
          const step = app.attempt(type as never)
          // One region that refuses an event stops it for the others.
          if (a.status === "refused" || b.status === "refused") {
            expect(step.status).toBe("refused")
            continue
          }
          const moved = a.status === "accepted" || b.status === "accepted"
          expect(step.status).toBe(moved ? "accepted" : "ignored")
          first = nextFirst
          second = nextSecond
          expect(app.get()).toEqual({ state: "on", data: { one: first, two: second } })
        }
        app.stop()
      }),
      runs(100),
    )
  },
  limit,
)

it(
  "interleave finds a race exactly when order changes the place or a refusal",
  async () => {
    const pair = fc.tuple(fc.constantFrom(...events), fc.constantFrom(...events))
    await fc.assert(
      fc.property(machines, pair, (spec, [one, two]) => {
        const run = (types: string[]) => {
          let place = start(spec)
          const refusals: string[] = []
          for (const type of types) {
            const [outcome, next] = expected(spec, place, type)
            if (outcome.status === "refused") refusals.push(outcome.reason)
            place = next
          }
          return JSON.stringify([place, refusals])
        }
        const same = run([one, two]) === run([two, one])
        const result = interleave(build(spec) as never, { lanes: [[one], [two]] as never })
        expect(result.status).toBe(same ? "same" : "different")
      }),
      runs(100),
    )
  },
  limit,
)
