import {
  QueryObserver,
  type DefaultError,
  type QueryClient,
  type QueryKey,
  type QueryObserverOptions,
  type QueryObserverResult,
} from "@tanstack/query-core"

import type { Source } from "./binding.js"
import { derive, follow, intrinsic } from "./dom/bind.js"
import { transaction } from "./dom/transaction.js"

/** One observer per consumer. The application owns the client and cache. */
function observe<
  Data,
  Error = DefaultError,
  Selected = Data,
  const Key extends QueryKey = QueryKey,
>(
  client: () => QueryClient,
  options: () => QueryObserverOptions<Data, Error, Selected, Data, Key>,
): () => QueryObserverResult<Selected, Error> {
  type Result = QueryObserverResult<Selected, Error>
  let current:
    | {
        client: QueryClient
        observer: QueryObserver<Data, Error, Selected, Data, Key>
        source: Source<Result>
      }
    | undefined
  const inputs = derive(() => ({ client: client(), options: options() }))
  return follow(inputs, ({ client, options }) => {
    const work = transaction()
    const preview = client.defaultQueryOptions({ ...options, _optimisticResults: "optimistic" })
    const cache = client.getQueryCache()
    const existing = cache.get<Data, Error, Data, Key>(preview.queryHash)
    const entry = existing ?? cache.build(client, preview)
    const state = entry.state
    const unchanged = () =>
      cache.get<Data, Error, Data, Key>(preview.queryHash) === entry && entry.state === state
    // A cold entry can expire between slices (gcTime: 0). If the cache
    // is still empty, setOptions can rebuild it from the same inputs.
    work.checks.push(() => unchanged() || (!existing && !cache.get(preview.queryHash)))
    if (!existing)
      work.discard.push(() => {
        if (unchanged() && !entry.getObserversCount()) cache.remove(entry)
      })

    const retained = current?.client === client ? current : undefined
    // The constructor installs its options on the shared query, even before
    // subscribe. Preserve a live viewer's query function until commit.
    const observer =
      retained?.observer ??
      new QueryObserver<Data, Error, Selected, Data, Key>(
        client,
        existing
          ? { ...existing.options, queryKey: preview.queryKey, queryHash: preview.queryHash }
          : preview,
      )
    // A speculative result moves the observer's comparison cursor. Restore it
    // before yielding so a live notification equal to the preview still fires.
    const previous = retained && client.defaultQueryOptions(observer.options)
    let snapshot: Result
    try {
      observer.getOptimisticResult(preview)
      snapshot = observer.getCurrentResult()
    } finally {
      if (previous) observer.getOptimisticResult(previous)
    }
    const source: Source<Result> = retained?.source ?? {
      get: () => observer.getCurrentResult(),
      subscribe: (notify) => observer.subscribe(notify),
    }
    work.effects.push(() => {
      observer.setOptions(options)
      current = { client, observer, source }
    })
    return { source, snapshot }
  })
}

export const query: <
  Data,
  Error = DefaultError,
  Selected = Data,
  const Key extends QueryKey = QueryKey,
>(
  client: QueryClient,
  options: QueryObserverOptions<Data, Error, Selected, Data, Key>,
) => QueryObserverResult<Selected, Error> = /* @__PURE__ */ intrinsic(observe)
