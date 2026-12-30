import { QueryObserver, type QueryClient } from "@tanstack/query-core"
import * as f from "@understudy-build/fsm"
import { machine, source } from "@understudy-build/fsm/dom"

import { online } from "./browser.ts"
import type { Filters } from "./domain.ts"
import type { Api } from "./http.ts"
import { Icon } from "./icons.tsx"
import type { Navigation } from "./routes.ts"

type Change = { base: Filters; q: string }
const pending = f.data<Change>
const edit = { type: f.to("typing"), submit: f.to("loading"), cancel: f.to("idle") } as const
const search = f.machine("idle", {
  idle: edit,
  typing: f.on(pending, {
    ...edit,
    pause: f.after(
      100,
      f.to("loading", (change) => change),
    ),
  }),
  loading: f.on(pending, {
    ...edit,
    load: f.task({ done: "idle", fail: f.to("failed", (change, error) => ({ ...change, error })) }),
  }),
  failed: f.on(f.data<Change & { error: unknown }>, edit),
})

type Options = {
  client: QueryClient
  list: Api["list"]
  nav: Pick<Navigation, "go" | "get" | "subscribe">
  desktop: () => boolean
}

export function searchBox({ client, list, nav, desktop }: Options) {
  // The field owns the text being typed. The URL describes the page still on screen.
  const load: f.TaskOf<typeof search, "load"> = async ({ base, q }, { signal }) => {
    const route = nav.get()
    if (route?.screen !== "inbox" || route.filters !== base) return
    const filters = { ...base, q, page: 1 }
    const options = list(filters)
    // Leaving releases our interest. Query aborts only when the last reader leaves.
    const observer = new QueryObserver(client, options)
    const release = observer.subscribe(() => {})
    const leave = nav.subscribe(release)
    signal.addEventListener("abort", release)
    try {
      const result = await client.query(options)
      if (signal.aborted || nav.get() !== route) return
      const id = desktop() ? result.items[0]?.id : undefined
      nav.go(
        { account: route.account, screen: "inbox", filters, ...(id && { id }) },
        { replace: true },
      )
    } finally {
      signal.removeEventListener("abort", release)
      leave()
      release()
    }
  }
  return function Search({ filters }: { filters: Filters }) {
    const view = machine(search, { tasks: { load } })
    const connected = source(online)
    const current = view.state !== "idle" && view.data.base === filters
    const text = current ? view.data.q : filters.q
    const busy = current && view.state === "loading"
    const failed = current && view.state === "failed"
    const { type, submit, cancel } = view.send
    return (
      <>
        <div class="search">
          <Icon name="search" />
          <input
            id="search"
            aria-label="Search tickets"
            aria-busy={current && (view.state === "typing" || busy)}
            placeholder="Search tickets…"
            value={text}
            onInput={(event) => {
              const q = event.currentTarget.value.slice(0, 120)
              if (q === filters.q) cancel()
              else if (q) type({ base: filters, q })
              else submit({ base: filters, q })
            }}
            onKeydown={(event) => {
              if (event.isComposing) return
              if (event.key === "Escape") cancel()
              if (event.key === "Enter" && !busy) submit({ base: filters, q: text })
            }}
          />
          {busy && !connected && (
            <small class="muted" role="status">
              Reconnect to search.
            </small>
          )}
          {text ? (
            <button
              aria-label="Clear search"
              class="icon-button"
              onClick={() => (filters.q ? submit({ base: filters, q: "" }) : cancel())}
            >
              <Icon name="close" />
            </button>
          ) : (
            <kbd>/</kbd>
          )}
        </div>
        {failed && (
          <div role="alert">
            {view.data.error instanceof Error ? view.data.error.message : "Search failed."}{" "}
            <button class="secondary" onClick={() => submit({ base: filters, q: text })}>
              Retry
            </button>
          </div>
        )}
      </>
    )
  }
}
