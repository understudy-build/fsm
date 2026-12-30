import * as f from "@understudy-build/fsm"
import type { Source } from "@understudy-build/fsm/dom"

import { release } from "../release.js"

const delivery = f.machine("held", {
  held: { undo: "cancelled", flush: "posting", due: f.after(5_000, "posting") },
  posting: { deliver: f.task({ done: "sent", fail: "failed" }) },
  sent: {},
  cancelled: {},
  failed: {},
})

type Outcome = "sent" | "cancelled" | "failed"
type Post = (id: number, message: { text: string; signal: AbortSignal }) => Promise<void>
type Entry = { id: number; text: string; phase: "held" | "posting" }
type Job = {
  entry: Entry
  done: Promise<Outcome>
  undo: () => void
  flush: () => void
  stop: () => void
}

// One accepted reply per conversation at a time. Never start a timer for a row on screen.
export function outbox({
  post,
  settle,
  changed,
}: {
  post: Post
  changed: (id: number) => void
  settle: (entry: Entry, outcome: Outcome) => void
}) {
  const jobs = new Map<number, Job>()
  const listeners = new Set<() => void>()
  let list: readonly Entry[] = []
  let disposed = false
  const pending: Source<readonly Entry[]> = {
    get: () => list,
    subscribe(notify) {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
  }
  function publish(id: number) {
    list = Array.from(jobs.values(), (job) => job.entry)
    changed(id)
    for (const notify of listeners) notify()
  }
  function queue(id: number, text: string) {
    if (disposed || jobs.has(id) || !text.trim()) return
    const receipt = Promise.withResolvers<Outcome>()
    const actor = f.actor(delivery, {
      tasks: { deliver: (_, { signal }) => post(id, { text, signal }) },
    })
    const job: Job = {
      entry: { id, text, phase: "held" },
      done: receipt.promise,
      undo: () => actor.view.send.undo?.(),
      flush: () => actor.view.send.flush?.(),
      stop() {
        receipt.resolve("cancelled")
        actor.stop()
      },
    }
    jobs.set(id, job)
    actor.subscribe(({ state }) => {
      if (disposed || jobs.get(id) !== job) return
      if (state === "held" || state === "posting") {
        job.entry = { id, text, phase: state }
      } else {
        jobs.delete(id)
        settle(job.entry, state)
        receipt.resolve(state)
        actor.stop()
      }
      publish(id)
    })
    publish(id)
  }
  return {
    pending,
    queue,
    current: (id: number) => jobs.get(id)?.entry,
    undo(id: number) {
      jobs.get(id)?.undo()
    },
    flush(id: number) {
      const job = jobs.get(id)
      if (!job) return Promise.resolve("empty" as const)
      job.flush()
      return job.done
    },
    stop() {
      disposed = true
      const stops = Array.from(jobs.values(), (job) => job.stop)
      jobs.clear()
      listeners.clear()
      list = []
      release(stops)
    },
  }
}
