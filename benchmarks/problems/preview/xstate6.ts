import { createActor, createCallbackLogic, setup, types } from "xstate6"

import type { Preview, Services } from "./spec.js"

export function create({ serve }: Services): Preview {
  const preview = setup({
    schemas: {
      context: types<{
        last: number
        current: number | null
        building: readonly number[]
        crashed: number | null
      }>(),
      events: {
        build: types<{}>(),
        ready: types<{ revision: number }>(),
        crash: types<{ revision: number }>(),
      },
    },
    actors: {
      process: createCallbackLogic<{ type: "none" }, number>(({ input: revision, sendBack }) => {
        const process = new AbortController()
        serve(revision, {
          signal: process.signal,
          ready: () => sendBack({ type: "ready", revision }),
        }).catch(() => sendBack({ type: "crash", revision }))
        return () => process.abort()
      }),
    },
  }).createMachine({
    context: { last: 0, current: null, building: [], crashed: null },
    on: {
      build: ({ context }, enq) => {
        const revision = context.last + 1
        enq.spawn("process", { id: `revision ${revision}`, input: revision })
        return {
          context: { last: revision, building: [...context.building, revision], crashed: null },
        }
      },
      ready: ({ context: { current, building }, event: { revision }, children }, enq) => {
        if (!building.includes(revision)) return
        for (const other of building) if (other < revision) enq.stop(children[`revision ${other}`])
        if (current !== null) enq.stop(children[`revision ${current}`])
        return {
          context: { current: revision, building: building.filter((other) => other > revision) },
        }
      },
      crash: ({ context: { current, building }, event: { revision }, children }, enq) => {
        enq.stop(children[`revision ${revision}`])
        return {
          context: {
            current: current === revision ? null : current,
            building: building.filter((other) => other !== revision),
            crashed: revision,
          },
        }
      },
    },
  })

  const app = createActor(preview).start()
  return {
    build: () => app.trigger.build(),
    see() {
      const { current, building, crashed } = app.getSnapshot().context
      return { current, building, crashed }
    },
    stop: () => void app.stop(),
  }
}
