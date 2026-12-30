import type { QueryClient } from "@tanstack/query-core"
import type { Source } from "@understudy-build/fsm/dom"
import * as v from "valibot"

import { Problem, type Account, type Page, type Patch, type Ticket } from "../domain.ts"
import { keys } from "../keys.ts"
import { fields, type Change, type Fields } from "./draft.ts"

export type Service = {
  account: Account
  client: QueryClient
  patch: (id: number, request: { body: Patch; signal: AbortSignal }) => Promise<Ticket>
  refresh: (id: number) => void
}
export type Outcome =
  | { status: "saved" }
  | { status: "failed"; problem: Problem }
  | { status: "stopped" }
export type Activity =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "failed"; problem: Problem; change: Change }

type Batch = { change: Change; version: number } & PromiseWithResolvers<Outcome>
type Edit = {
  // Newest server copy seen while saving, from a row or the ticket. A failure restores its fields.
  latest: Fields & Pick<Ticket, "version">
  sending: Batch | undefined
  queued: Batch | undefined
}

const idle: Activity = { kind: "idle" }
const saving: Activity = { kind: "saving" }

function decode(error: unknown): Problem {
  const result = v.safeParse(Problem, error)
  return result.success
    ? result.output
    : { code: "failure", message: "Something went wrong. Try again." }
}

function matches(ticket: Fields, values: Fields) {
  return (
    ticket.subject === values.subject &&
    ticket.status === values.status &&
    ticket.priority === values.priority &&
    ticket.assignee === values.assignee
  )
}

/**
 * The cache shows the newest server ticket with unsaved changes on top. Any server data that
 * arrives during a save is adopted, then the changes are applied again. A failure removes the
 * changes and leaves that newest ticket, so no snapshot can overwrite it.
 */
export function saves({ account, client, patch, refresh }: Service) {
  const cacheKeys = keys(account)
  const cache = client.getQueryCache()
  const controller = new AbortController()
  const { signal } = controller
  const edits = new Map<number, Edit>()
  const activities = new Map<number, Activity>()
  const listeners = new Set<() => void>()

  function report(id: number, activity: Activity) {
    if (activity.kind === "idle") activities.delete(id)
    else activities.set(id, activity)
    for (const notify of listeners) notify()
  }

  function sync(id: number, edit: Edit) {
    const key = cacheKeys.ticket(id)
    const detail = client.getQueryData<Ticket>(key)
    const pages = client.getQueriesData<Page>({ queryKey: cacheKeys.lists })
    const rows = pages.flatMap(([, page]) => page?.items.filter((item) => item.id === id) ?? [])
    const copies = detail ? [...rows, detail] : rows
    for (const copy of copies) if (copy.version > edit.latest.version) edit.latest = copy

    // A copy keeps its own version and message text. Only the edited fields are overlaid.
    const values = { ...fields(edit.latest), ...edit.sending?.change, ...edit.queued?.change }
    // Each write runs sync again through the cache listener. Update from the current value.
    function write<T>(queryKey: readonly unknown[], update: (data: T) => T) {
      const updatedAt = client.getQueryState(queryKey)?.dataUpdatedAt ?? Date.now()
      client.setQueryData<T>(queryKey, (old) => old && update(old), { updatedAt })
    }
    if (detail && !matches(detail, values)) write<Ticket>(key, (old) => ({ ...old, ...values }))
    for (const [queryKey, page] of pages) {
      if (!page?.items.some((item) => item.id === id && !matches(item, values))) continue
      write<Page>(queryKey, (old) => ({
        ...old,
        items: old.items.map((item) => (item.id === id ? { ...item, ...values } : item)),
      }))
    }
  }

  const unsubscribe = cache.subscribe((event) => {
    if (!edits.size || event.type !== "updated" || event.action.type !== "success") return
    const [scope, owner] = event.query.queryKey
    if (scope !== cacheKeys.root[0] || owner !== account) return
    for (const [id, edit] of edits) sync(id, edit)
  })

  function settle(id: number, { edit, activity }: { edit: Edit; activity: Activity }) {
    edit.sending = undefined
    edit.queued = undefined
    sync(id, edit)
    edits.delete(id)
    report(id, activity)
  }

  function next(edit: Edit) {
    edit.sending = edit.queued
    edit.queued = undefined
    return edit.sending
  }

  async function run(id: number, edit: Edit) {
    let version = 0
    for (let batch = next(edit); batch; batch = next(edit)) {
      // Advance only past our own save. Another agent's version must still conflict.
      version = Math.max(version, batch.version)
      let saved: Ticket
      try {
        saved = await patch(id, { body: { version, ...batch.change }, signal })
      } catch (error) {
        if (signal.aborted) return
        const problem = decode(error)
        const dropped = edit.queued
        const change = { ...batch.change, ...dropped?.change }
        settle(id, { edit, activity: { kind: "failed", problem, change } })
        batch.resolve({ status: "failed", problem })
        dropped?.resolve({ status: "failed", problem })
        refresh(id)
        return
      }
      if (signal.aborted) return
      version = saved.version
      edit.sending = undefined
      if (saved.version >= edit.latest.version) edit.latest = saved
      client.setQueryData<Ticket>(cacheKeys.ticket(id), (old) =>
        old && old.version < saved.version ? saved : old,
      )
      sync(id, edit)
      if (!edit.queued) settle(id, { edit, activity: idle })
      batch.resolve({ status: "saved" })
    }
    refresh(id)
  }

  /** `ticket` is the one on screen. The server compares its version with the current one. */
  function save(ticket: Ticket, change: Change): Promise<Outcome> {
    if (signal.aborted) return Promise.resolve({ status: "stopped" })
    const { id, version } = ticket
    const current = edits.get(id)
    const edit: Edit = current ?? { latest: ticket, sending: undefined, queued: undefined }
    const batch: Batch = edit.queued ?? { change, version, ...Promise.withResolvers<Outcome>() }
    batch.change = { ...batch.change, ...change }
    batch.version = Math.max(batch.version, version)
    edit.queued = batch
    if (!current) {
      // Adopt a newer cached copy before the overlay hides which fields it changed.
      edits.set(id, edit)
      sync(id, edit)
      report(id, saving)
      void run(id, edit)
    } else sync(id, edit)
    return batch.promise
  }

  return {
    save,
    activity: (id: number): Source<Activity> => ({
      get: () => activities.get(id) ?? idle,
      subscribe(notify) {
        listeners.add(notify)
        return () => listeners.delete(notify)
      },
    }),
    retry(ticket: Ticket) {
      const activity = activities.get(ticket.id)
      if (activity?.kind === "failed") void save(ticket, activity.change)
    },
    dismiss(id: number) {
      if (activities.get(id)?.kind === "failed") report(id, idle)
    },
    stop() {
      if (signal.aborted) return
      controller.abort()
      unsubscribe()
      for (const [id, edit] of edits) {
        const batches = [edit.sending, edit.queued]
        edit.sending = undefined
        edit.queued = undefined
        sync(id, edit)
        for (const batch of batches) batch?.resolve({ status: "stopped" })
      }
      edits.clear()
      activities.clear()
      listeners.clear()
    },
  }
}
