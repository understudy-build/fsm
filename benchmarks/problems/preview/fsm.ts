import * as f from "@understudy-build/fsm"
import { watch } from "@understudy-build/fsm/activities"

import type { Preview, Services } from "./spec.js"

type Site = {
  last: number
  current: number | null
  building: readonly number[]
  crashed: number | null
}

const preview = f.machine(
  { state: "open", data: { last: 0, current: null, building: [], crashed: null } },
  {
    open: f.on(f.data<Site>, {
      build: f.stay(({ last, current, building }) => ({
        last: last + 1,
        current,
        building: [...building, last + 1],
        crashed: null,
      })),
      // A process runs for as long as its revision is on screen or building.
      serve: watch<void>()(
        ({ current, building }: Site) => (current === null ? building : [current, ...building]),
        {
          each: f.stay((site, { id }) =>
            site.building.includes(id)
              ? { ...site, current: id, building: site.building.filter((other) => other > id) }
              : site,
          ),
          fail: f.stay(({ last, current, building }, { id }) => ({
            last,
            current: current === id ? null : current,
            building: building.filter((other) => other !== id),
            crashed: id,
          })),
        },
      ),
    }),
  },
)

export function create({ serve }: Services): Preview {
  const app = f.actor(preview, {
    watch: {
      serve(revision, { signal, push, fail }) {
        serve(revision, { signal, ready: push }).catch(fail)
      },
    },
  })
  return {
    build: () => void app.view.send.build(),
    see() {
      const { current, building, crashed } = app.get().data
      return { current, building, crashed }
    },
    stop: () => app.stop(),
  }
}
