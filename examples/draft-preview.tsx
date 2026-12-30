/** @jsxImportSource @understudy-build/fsm/dom */
import type { QueryClient, QueryOptions } from "@tanstack/query-core"
import { query } from "@understudy-build/fsm/query"

type Props = { client: QueryClient; read: QueryOptions<string> & { queryKey: readonly string[] } }

export function SavedDocument({ client, read }: Props) {
  const saved = query(client, read)
  return (
    <section aria-label="Preview">
      <output aria-label="Saved document" aria-busy={saved.isFetching}>
        {saved.data}
      </output>
      <button disabled={saved.isFetching} onClick={() => void saved.refetch()}>
        Refresh
      </button>
      {saved.isRefetching && <p>Refreshing…</p>}
      {saved.isError && <p>Preview unavailable</p>}
    </section>
  )
}
