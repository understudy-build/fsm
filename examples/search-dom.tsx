/** @jsxImportSource @understudy-build/fsm/dom */
import type { ActorOf } from "@understudy-build/fsm"
import { actor, deferred } from "@understudy-build/fsm/dom"

import { Results } from "./results-dom.js"
import { blocks } from "./results.js"
import type { search } from "./search.js"

export function Search({ session }: { session: ActorOf<typeof search> }) {
  const view = actor(session)
  const hits = deferred(view.state === "ready" ? view.data.hits : undefined)
  return (
    <section aria-label="Search">
      <input
        type="search"
        aria-label="Find"
        onInput={(event) => view.send.search({ query: event.currentTarget.value })}
      />
      {view.match({
        idle: () => <p>Type to search</p>,
        loading: ({ data, send }) => (
          <>
            <output>
              Received {data.received} for {data.query}
            </output>
            <button onClick={send.cancel}>Cancel</button>
          </>
        ),
        ready: ({ data }) => (
          <>
            {hits === data.hits ? (
              <Results groups={blocks(Array.from(new Set(hits)))} />
            ) : (
              <output>Preparing results for {data.query}</output>
            )}
          </>
        ),
        failed: ({ data, send }) => <button onClick={send.retry}>Retry {data.query}</button>,
      })}
    </section>
  )
}
