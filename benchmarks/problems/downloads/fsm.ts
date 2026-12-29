import * as f from "@understudy-build/fsm"
import { child } from "@understudy-build/fsm/compose"

import type { Services, Shelf } from "./spec.js"

type Part = { id: string; bytes: number }
const part = f.data<Part>
const keep = (current: Part) => current

const transfer = f.machine(
  { state: "running", data: { id: "", bytes: 0 } },
  {
    running: f.on(part, {
      pause: f.to("paused", keep),
      fetch: f.task(
        { result: f.data<void>, progress: f.data<number> },
        {
          each: f.stay(({ id, bytes }, more) => ({ id, bytes: bytes + more })),
          done: f.to("done", keep),
          fail: f.to("failed", keep),
        },
      ),
    }),
    paused: f.on(part, { resume: f.to("running", keep) }),
    failed: f.on(part, { resume: f.to("running", keep) }),
    done: part,
  },
)

const shelf = f.machine(
  { state: "open", data: { files: [] } },
  {
    open: f.on(f.data<{ files: readonly string[] }>, {
      add: f.stay(({ files }, id: string) =>
        files.includes(id) ? f.refuse("listed") : { files: [...files, id] },
      ),
      remove: f.stay(({ files }, id: string) => ({ files: files.filter((file) => file !== id) })),
      transfers: child(transfer).each("files", {}),
    }),
  },
)

export function create({ open }: Services): Shelf {
  const app = f.actor(shelf, {
    children: {
      transfers: {
        initial: (id) => ({ state: "running", data: { id, bytes: 0 } }),
        tasks: {
          fetch: ({ id, bytes }, { signal, push }) => open({ id, from: bytes }, { signal, push }),
        },
      },
    },
  })
  const transfers = () => app.children.transfers ?? new Map<string, never>()
  return {
    add: (id) => void app.view.send.add(id),
    remove: (id) => void app.view.send.remove(id),
    pause: (id) => void transfers().get(id)?.view.send.pause?.(),
    resume: (id) => void transfers().get(id)?.view.send.resume?.(),
    pauseAll: () => transfers().forEach((row) => void row.view.send.pause?.()),
    see: () =>
      Object.fromEntries(
        [...transfers()].map(([id, row]) => {
          const { state, data } = row.get()
          return [id, { status: state, bytes: data.bytes }]
        }),
      ),
    stop: () => app.stop(),
  }
}
