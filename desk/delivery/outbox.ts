import * as f from "@understudy-build/fsm"
import type { Source } from "@understudy-build/fsm/dom"

import type { Account, Reply, Ticket, User } from "../domain.ts"
import { journal, type Storage } from "./journal.ts"
import { base, blank, requestBody, type Saved, undoWindow, workflow } from "./workflow.ts"

export type Options = {
  account: Account
  user: User
  send: (id: number, request: { body: Reply; signal: AbortSignal }) => Promise<Ticket>
  refresh: (id: number) => void
}
type Browser = { storage: () => Storage; online: Source<boolean> }
type Snapshot = {
  pending: readonly number[]
  storage: "saved" | "unreadable" | "unsaved"
}

function hold(due: number, { signal }: f.TaskScope) {
  return new Promise<void>((resolve) => {
    // A corrected system clock must not extend the window.
    const timer = setTimeout(resolve, Math.min(Math.max(due - Date.now(), 0), undoWindow))
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true })
  })
}

// Resolves after the delay, or as soon as the browser reconnects. Never resolves offline.
function connection(online: Source<boolean>): f.TaskOf<typeof workflow, "connect"> {
  return (delay, { signal }) =>
    new Promise((resolve) => {
      if (!delay && online.get()) return resolve()
      function settle() {
        if (!online.get()) return
        stop()
        resolve()
      }
      const leave = online.subscribe(settle)
      const timer = setTimeout(settle, delay)
      function stop() {
        leave()
        clearTimeout(timer)
      }
      signal.addEventListener("abort", stop, { once: true })
    })
}

function resume(work: Saved, user: User): Saved {
  if (work.state === "draft") return work
  if (user.role === "viewer") {
    const problem = { code: "forbidden", message: "Your role is now view-only." } as const
    return { state: "failed", data: { ...base(work.data), problem } }
  }
  // The page closed before the desk answered.
  if (work.state === "sending")
    return { state: "waiting", data: { ...work.data, uncertain: true, delay: 0 } }
  return work
}

/** One session per ticket. A session outlives the screens that show it. */
export function outbox({ account, user, send, refresh, storage, online }: Options & Browser) {
  const book = journal(storage, { account, identity: user.id })
  const sessions = new Map<number, f.ActorOf<typeof workflow>>()
  const readers = new Set<() => void>()
  const loaded = book.load()
  let snapshot: Snapshot = { pending: [], storage: loaded.status }
  let stopped = false

  function hasWork(work: Saved) {
    return work.state !== "draft" || !!work.data.reply || !!work.data.note
  }

  function commit() {
    const tickets = Array.from(sessions, ([id, session]) => ({ id, work: session.get() }))
    const saved = book.save(tickets.filter(({ work }) => hasWork(work)))
    const pending = tickets.filter(({ work }) => work.state !== "draft").map(({ id }) => id)
    const status = !saved ? "unsaved" : snapshot.storage === "unsaved" ? "saved" : snapshot.storage
    if (status === snapshot.storage && pending.join() === snapshot.pending.join()) return
    snapshot = { pending, storage: status }
    for (const notify of readers) notify()
  }

  function start(id: number, initial: Saved) {
    const session = f.actor(workflow, {
      initial,
      tasks: {
        hold,
        connect: connection(online),
        deliver: (job, { signal }) => send(id, { body: requestBody(job), signal }),
      },
    })
    let previous = session.get().state
    session.subscribe(({ state }) => {
      if (stopped) return
      const answered = previous === "sending" && state !== "sending" && state !== "waiting"
      previous = state
      commit()
      if (answered) refresh(id)
    })
    sessions.set(id, session)
    return session
  }

  for (const { id, work } of loaded.tickets) start(id, resume(work, user))
  if (loaded.tickets.length) commit()

  function stop() {
    if (stopped) return
    stopped = true
    for (const session of sessions.values()) session.stop()
    readers.clear()
  }

  function read<T>(select: (current: Snapshot) => T): Source<T> {
    return {
      get: () => select(snapshot),
      subscribe(notify) {
        readers.add(notify)
        return () => readers.delete(notify)
      },
    }
  }

  return {
    online,
    hasUnsent: () => Array.from(sessions.values()).some((session) => hasWork(session.get())),
    pending: read(({ pending }) => pending),
    count: read(({ pending }) => pending.length),
    storage: read(({ storage }) => storage),
    open: (id: number) => sessions.get(id) ?? start(id, { state: "draft", data: blank }),
    /** Hold the current draft for the undo window. Returns why it cannot be queued. */
    queue({ id, version, subject, status }: Ticket): string | undefined {
      if (user.role === "viewer") return "Your role is view-only."
      if (status === "closed") return "Reopen this ticket to write."
      const step = sessions.get(id)?.view.send.queue?.({
        version,
        subject,
        key: crypto.randomUUID(),
        due: Date.now() + undoWindow,
      })
      return step?.status === "refused" ? step.reason : undefined
    },
    stop,
    /** Forget this identity's drafts and pending messages. */
    clear() {
      stop()
      book.clear()
    },
  }
}
export type Outbox = ReturnType<typeof outbox>
