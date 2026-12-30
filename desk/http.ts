import type { QueryClient } from "@tanstack/query-core"
import * as v from "valibot"

import {
  Counts,
  Page,
  Problem,
  Session,
  Ticket,
  Change,
  type Filters,
  type Account,
  type Identity,
  type Patch,
  type Reply,
} from "./domain.ts"
import { keys } from "./keys.ts"

class RequestError extends Error {
  readonly code: Problem["code"]
  constructor(error: Problem) {
    super(error.message)
    this.code = error.code
  }
}

export function service(expired: () => void) {
  async function request<T>(
    path: string,
    { schema, ...init }: { schema: v.GenericSchema<unknown, T> } & RequestInit,
  ) {
    let response: Response
    try {
      response = await fetch("/api/" + path, {
        ...init,
        cache: "no-store",
        headers: init.body ? { "Content-Type": "application/json" } : {},
      })
    } catch {
      init.signal?.throwIfAborted()
      throw new RequestError({
        code: "offline",
        message: "Cannot reach the desk. Check your connection.",
      })
    }
    if (response.status === 401) expired()
    const json: unknown = await response.json().catch(() => null)
    if (response.ok) {
      const result = v.safeParse(schema, json)
      if (result.success) return result.output
    } else {
      const result = v.safeParse(Problem, json)
      if (result.success) throw new RequestError(result.output)
    }
    throw new RequestError({ code: "failure", message: "Unexpected response from the desk." })
  }

  function connect(account: Account, client: QueryClient) {
    const key = keys(account)
    const tickets = account + "/tickets"
    function refresh(id?: number) {
      void client.invalidateQueries({ queryKey: key.lists })
      void client.invalidateQueries({ queryKey: key.counts })
      void client.invalidateQueries({
        queryKey: id ? key.ticket(id) : key.tickets,
      })
    }
    function watch() {
      const events = new EventSource("/api/" + account + "/events")
      let reconnect = false
      events.onmessage = (event: MessageEvent<string>) => {
        let payload: unknown
        try {
          payload = JSON.parse(event.data)
        } catch {
          return
        }
        const data = v.safeParse(Change, payload)
        if (data.success) refresh(data.output.id)
      }
      events.onerror = () => {
        reconnect = true
        if (events.readyState === events.CLOSED && navigator.onLine)
          void request("session", { schema: Session })
            .then((s) => {
              if (!s.user) expired()
            })
            .catch(() => {})
      }
      events.onopen = () => {
        if (reconnect) refresh()
        reconnect = false
      }
      return () => events.close()
    }
    return {
      refresh,
      watch,
      counts: {
        queryKey: key.counts,
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          request(account + "/counts", { schema: Counts, signal }),
      },
      list(filters: Filters) {
        const params = new URLSearchParams({ ...filters, page: String(filters.page) })
        return {
          queryKey: key.list(filters),
          queryFn: async ({ signal }: { signal: AbortSignal }) => {
            const page = await request(tickets + "?" + params.toString(), { schema: Page, signal })
            // Retained rows link back to the page that supplied them.
            return { ...page, filters }
          },
        }
      },
      ticket(id: number) {
        return {
          queryKey: key.ticket(id),
          queryFn: ({ signal }: { signal: AbortSignal }) =>
            request(tickets + "/" + id, { schema: Ticket, signal }),
        }
      },
      patch: (id: number, { body, signal }: { body: Patch; signal: AbortSignal }) =>
        request(tickets + "/" + id, {
          schema: Ticket,
          method: "PATCH",
          body: JSON.stringify(body),
          signal,
        }),
      send: (id: number, { body, signal }: { body: Reply; signal: AbortSignal }) =>
        request(tickets + "/" + id + "/replies", {
          schema: Ticket,
          method: "POST",
          body: JSON.stringify(body),
          signal,
        }),
    }
  }
  return {
    session: () => request("session", { schema: Session }),
    login: (as: Identity, signal: AbortSignal) =>
      request("session", { schema: Session, method: "POST", signal, body: JSON.stringify({ as }) }),
    logout: () => request("session", { schema: Session, method: "DELETE" }),
    connect,
  }
}

export type Api = ReturnType<ReturnType<typeof service>["connect"]>
