import * as p from "../src/index.js"

export type State = p.Cases<{
  idle: void
  loading: { query: string; received: number }
  ready: { query: string; hits: readonly string[] }
  failed: { query: string; error: "timeout" | "offline" }
}>
type Event = p.Cases<{
  search: { query: string }
  cancel: void
  progress: { received: number }
  found: { hits: readonly string[] }
  failed: void
  retry: void
}>

function begin(state: State, { query }: Extract<Event, { _tag: "search" }>) {
  const text = query.trim()
  if (state._tag === "loading" && state.query === text) return p.refuse("pending")
  return text ? { query: text, received: 0 } : p.refuse("empty")
}

const submit = { search: p.to("loading", begin) }

export const search = p.machine<{ state: State; event: Event }>()({
  initial: "idle",
  internal: ["progress", "found", "failed"],
  states: {
    idle: submit,
    loading: {
      ...submit,
      cancel: "idle",
      progress: p.stay(({ query }, { received }) => ({ query, received })),
      found: p.to("ready", ({ query }, { hits }) => p.emit({ query, hits }, { _tag: "record", query })),
      failed: p.to("failed", ({ query }) => ({ query, error: "offline" })),
      [p.after]: [5_000, p.to("failed", ({ query }) => ({ query, error: "timeout" }))],
    },
    ready: submit,
    failed: { ...submit, retry: p.to("loading", ({ query }) => ({ query, received: 0 })) },
  },
})

export type Lookup = (
  query: string,
  options: { signal: AbortSignal; progress: (received: number) => void },
) => Promise<readonly string[]>

export function searchBox(lookup: Lookup, record: (query: string) => void) {
  return p.actor(search, {
    onOutput: { record: ({ query }) => record(query) },
    work: {
      async loading({ query }, { signal, send }) {
        try {
          const hits = await lookup(query, {
            signal,
            progress: (received) => send({ _tag: "progress", received }),
          })
          return { _tag: "found", hits }
        } catch {
          return "failed" as const
        }
      },
    },
  })
}
