import type { QueryClient } from "@tanstack/query-core"
import type { Source } from "@understudy-build/fsm/dom"

import { outbox } from "../delivery/outbox.js"
import { release } from "../release.js"
import type { Account, Ticket } from "../sample.js"
import { closing } from "./close.js"

type Draft = { kind: "draft" | "failed"; text: string }
export type AccountApi = {
  account: Account
  ticket: (id: number) => Ticket
  read: (id: number, signal: AbortSignal) => Promise<Ticket>
  post: (id: number, input: { text: string; signal: AbortSignal }) => Promise<void>
  sent: ReadonlyMap<number, readonly string[]>
  closed: ReadonlySet<number>
  markClosed: (id: number) => void
  fault: () => boolean
  toggle: () => void
}

// Services are stable for this account. Screens only borrow the parts they consume.
export function openAccount({ client, api }: { client: QueryClient; api: AccountApi }) {
  const queryKey = ["ticket", api.account] as const
  const drafts = new Map<number, Draft>()
  type Key = number | "reports" | "fault"
  const listeners = new Map<Key, Set<() => void>>()
  let revision = 0
  function notify(key: Key) {
    revision++
    listeners.get(key)?.forEach((listener) => listener())
  }
  // One snapshot per revision. Only readers of the changed ticket are notified on a keystroke.
  function read<T>(key: Key, select: () => T): Source<T> {
    let seen = -1
    let snapshot: T
    return {
      get() {
        if (seen !== revision) {
          snapshot = select()
          seen = revision
        }
        return snapshot
      },
      subscribe(listener) {
        const readers = listeners.get(key) ?? new Set<() => void>()
        readers.add(listener)
        listeners.set(key, readers)
        return () => {
          readers.delete(listener)
          if (!readers.size) listeners.delete(key)
        }
      },
    }
  }
  let delivered = 0
  let failed = 0
  const delivery = outbox({
    post: api.post,
    changed(id) {
      notify(id)
      notify("reports")
      notify("fault")
    },
    settle({ id, text }, outcome) {
      if (outcome === "failed") failed++
      if (outcome === "sent") {
        delivered++
        drafts.delete(id)
      } else drafts.set(id, { text, kind: outcome === "failed" ? "failed" : "draft" })
    },
  })
  const closingTickets = closing({ flush: delivery.flush, markClosed: api.markClosed })
  function detail(id: number) {
    return {
      queryKey: [...queryKey, id] as const,
      staleTime: Infinity,
      queryFn: ({ signal }: { signal: AbortSignal }) => api.read(id, signal),
    }
  }
  function state(id: number) {
    const job = delivery.current(id)
    const draft = drafts.get(id)
    const history = api.sent.get(id)
    const phase = api.closed.has(id)
      ? "closed"
      : closingTickets.busy(id)
        ? "closing"
        : (job?.phase ?? draft?.kind ?? (history ? "sent" : "open"))
    const text = job?.text ?? draft?.text ?? (history ? "" : "I’ll check that for you now.")
    const locked =
      phase === "closed" || phase === "closing" || phase === "posting" || phase === "held"
    return {
      phase,
      text,
      locked,
      canClose: !api.closed.has(id) && !closingTickets.busy(id) && !(draft?.text.trim() && !job),
      last: history?.at(-1),
    }
  }
  const inbox = {
    client,
    detail,
    row: (id: number) => read(id, () => state(id)),
    ticket: api.ticket,
    edit(id: number, text: string) {
      if (state(id).locked) return
      drafts.set(id, { kind: "draft", text })
      notify(id)
    },
    queue(id: number) {
      const current = state(id)
      if (current.locked) return
      delivery.queue(id, current.text)
    },
    async close(id: number) {
      if (!state(id).canClose) return
      const closing = closingTickets.close(id)
      notify(id)
      try {
        await closing
      } finally {
        notify(id)
        notify("reports")
      }
    },
    undo: delivery.undo,
  }
  return {
    inbox,
    tray: { pending: delivery.pending, undo: delivery.undo },
    reports: {
      summary: read("reports", () => ({
        closed: api.closed.size,
        delivered,
        waiting: delivery.pending.get().length,
        failed,
      })),
    },
    faults: {
      armed: read("fault", api.fault),
      toggle() {
        api.toggle()
        notify("fault")
      },
    },
    stop() {
      listeners.clear()
      drafts.clear()
      // A failing cache listener must not strand the other private tickets.
      const cache = client.getQueryCache()
      const evictions = cache.findAll({ queryKey }).map((query) => () => cache.remove(query))
      release([closingTickets.stop, delivery.stop, ...evictions])
    },
  }
}
