/** @jsxImportSource @understudy-build/fsm/dom */
import {
  keepPreviousData,
  QueryClient,
  QueryObserver,
  type QueryKey,
  type QueryObserverOptions,
  type QueryObserverResult,
} from "@tanstack/query-core"
import * as f from "@understudy-build/fsm"
import { machine, source } from "@understudy-build/fsm/dom"
import { query } from "@understudy-build/fsm/query"

export type Summary = { id: number; subject: string }
export type Ticket = Summary & { text: string }
export type Page = { items: Summary[]; total: number }
export type Route = { q: string; page: number; id: number }
type Read<T> = {
  queryKey: QueryKey
  queryFn: (context: { signal: AbortSignal }) => Promise<T>
}
export type Api = {
  list: (route: Pick<Route, "q" | "page">) => Read<Page>
  ticket: (id: number) => Read<Ticket>
}

/**
 * plain: the route changes at once and an uncached list starts empty, as Relay does today.
 * kept: the same, with the previous list as placeholder data.
 * held: the route changes once the list and the conversation have both loaded.
 */
export type Mode = "plain" | "kept" | "held"
export const modes: Mode[] = ["plain", "kept", "held"]
export const pageSize = 2

/** Relay's cache settings. */
export const cache = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 15_000, gcTime: 60_000 } },
  })

export const address = ({ q, page, id }: Route) => `/${id}?q=${q}&page=${page}`

/** Stands in for browser history. A `go` from outside the screen plays the Back button. */
export function location(start: Route) {
  let current = start
  const readers = new Set<() => void>()
  return {
    get: () => current,
    subscribe(notify: () => void) {
      readers.add(notify)
      return () => void readers.delete(notify)
    },
    go(to: Route) {
      current = to
      for (const notify of Array.from(readers)) notify()
    },
  }
}

type Visit = { from: Route; to: Route }
const start = f.to("loading", (_: unknown, visit: Visit) => visit)
const visits = f.machine("idle", {
  idle: { start },
  loading: f.on(f.data<Visit>, {
    start,
    cancel: f.to("idle"),
    load: f.task({
      done: "idle",
      fail: f.to("failed", (visit, error) => ({ ...visit, error })),
    }),
  }),
  failed: f.on(f.data<Visit & { error: unknown }>, { start, cancel: f.to("idle") }),
})

const reason = (error: unknown) => (error instanceof Error ? error.message : "Try again.")

type Options = {
  client: QueryClient
  api: Api
  route: ReturnType<typeof location>
  mode: Mode
}

export function desk({ client, api, route, mode }: Options) {
  /** Observe a read until `signal` aborts. The last observer to leave aborts the request. */
  function lease<T>(read: QueryObserverOptions<T>, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      const observer = new QueryObserver(client, read)
      function settle(result: QueryObserverResult<T>) {
        if (result.isSuccess) resolve()
        else if (result.isError && !result.isFetching) reject(result.error)
      }
      const release = observer.subscribe(settle)
      signal.addEventListener("abort", () => {
        release()
        reject(signal.reason)
      })
      settle(observer.getCurrentResult())
    })
  }

  const load: f.TaskOf<typeof visits, "load"> = async ({ to }, { signal }) => {
    const visit = new AbortController()
    const end = () => visit.abort()
    signal.addEventListener("abort", end)
    // Back, or any other navigation, wins over a visit that is still loading.
    const leave = route.subscribe(end)
    try {
      await Promise.all([lease(api.list(to), visit.signal), lease(api.ticket(to.id), visit.signal)])
      if (!visit.signal.aborted) route.go(to)
    } catch (error) {
      if (!visit.signal.aborted) throw error
    } finally {
      leave()
      end()
    }
  }

  function Conversation({ id, summary }: { id: number; summary: Summary | undefined }) {
    const detail = query(client, api.ticket(id))
    const subject = detail.data?.subject ?? summary?.subject
    return (
      <>
        {subject && <h2>{subject}</h2>}
        {detail.isPending && <p role="status">Opening conversation…</p>}
        {detail.isError && (
          <div role="alert">
            {reason(detail.error)}
            <button onClick={() => void detail.refetch()}>Retry conversation</button>
          </div>
        )}
        {detail.data && (
          <>
            <p>{detail.data.text}</p>
            <button>Reply to #{id}</button>
          </>
        )}
      </>
    )
  }

  /** `at` is the route on screen. `to` is where the user is heading, so rapid input accumulates. */
  function Screen({ at, to, go }: { at: Route; to: Route; go: (to: Route) => void }) {
    const list = query(client, {
      ...api.list(at),
      ...(mode === "kept" && { placeholderData: keepPreviousData }),
    })
    const rows = list.data?.items ?? []
    return (
      <>
        <output aria-label="Address">{address(at)}</output>
        <input
          type="search"
          aria-label="Search tickets"
          value={to.q}
          onInput={(event) => go({ ...to, q: event.currentTarget.value, page: 1 })}
        />
        <button onClick={() => go({ q: "urgent", page: 1, id: 7 })}>Open escalation</button>
        <section aria-label="Tickets" aria-busy={list.isFetching}>
          {list.isPending && <p role="status">Loading tickets…</p>}
          {list.isPlaceholderData && <p role="status">Updating tickets…</p>}
          {list.isError && (
            <div role="alert">
              {reason(list.error)}
              <button onClick={() => void list.refetch()}>Retry tickets</button>
            </div>
          )}
          <ul>
            {rows.map((row) => (
              <li key={row.id}>
                <button
                  aria-current={row.id === at.id ? "page" : undefined}
                  onClick={() => go({ ...to, id: row.id })}
                >
                  {row.subject}
                </button>
              </li>
            ))}
          </ul>
          <button disabled={to.page === 1} onClick={() => go({ ...to, page: to.page - 1 })}>
            Previous page
          </button>
          <button
            disabled={to.page * pageSize >= (list.data?.total ?? 0)}
            onClick={() => go({ ...to, page: to.page + 1 })}
          >
            Next page
          </button>
        </section>
        <section aria-label="Conversation">
          <Conversation key={at.id} id={at.id} summary={rows.find((row) => row.id === at.id)} />
        </section>
      </>
    )
  }

  function Direct() {
    const at = source(route)
    return <Screen at={at} to={at} go={route.go} />
  }

  function Held() {
    const at = source(route)
    const view = machine(visits, { tasks: { load } })
    const current = view.state !== "idle" && view.data.from === at
    const to = current ? view.data.to : at
    const { start, cancel } = view.send
    const go = (next: Route) => {
      if (address(next) === address(at)) cancel?.()
      else if (view.state !== "loading" || address(next) !== address(to))
        start({ from: at, to: next })
    }
    return (
      <>
        <Screen at={at} to={to} go={go} />
        {current && view.state === "loading" && (
          <p role="status">
            Opening {address(to)}… <button onClick={() => cancel?.()}>Cancel</button>
          </p>
        )}
        {current && view.state === "failed" && (
          <div role="alert">
            {reason(view.data.error)}
            <button onClick={() => go(to)}>Retry</button>
            <button onClick={() => cancel?.()}>Dismiss</button>
          </div>
        )}
      </>
    )
  }

  return mode === "held" ? Held : Direct
}
