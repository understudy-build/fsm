import * as f from "../src/index.js"

export type State = f.Cases<{
  idle: void
  loading: { query: string; received: number }
  ready: { query: string; hits: readonly string[] }
  failed: { query: string; error: "timeout" | "offline" }
}>
type Event = f.Cases<{
  search: { query: string }
  cancel: void
  progress: { received: number }
  found: { hits: readonly string[] }
  failed: void
  retry: void
}>

function begin(state: State, { query }: Extract<Event, { _tag: "search" }>) {
  const text = query.trim()
  if (state._tag === "loading" && state.query === text) return f.refuse("pending")
  return text ? { query: text, received: 0 } : f.refuse("empty")
}

const submit = { search: f.to("loading", begin) }

export const search = f.machine<{ state: State; event: Event }>()({
  initial: "idle",
  internal: ["progress", "found", "failed"],
  states: {
    idle: submit,
    loading: {
      ...submit,
      cancel: "idle",
      progress: f.stay(({ query }, { received }) => ({ query, received })),
      found: f.to("ready", ({ query }, { hits }) => f.emit({ query, hits }, { _tag: "record", query })),
      failed: f.to("failed", ({ query }) => ({ query, error: "offline" })),
      deadline: f.after(
        5_000,
        f.to("failed", ({ query }) => ({ query, error: "timeout" })),
      ),
    },
    ready: submit,
    failed: { ...submit, retry: f.to("loading", ({ query }) => ({ query, received: 0 })) },
  },
})

export type Lookup = (
  query: string,
  options: { signal: AbortSignal; progress: (received: number) => void },
) => Promise<readonly string[]>

export function searchBox(lookup: Lookup, record: (query: string) => void) {
  return f.actor(search, {
    onOutput: { record: ({ query }) => record(query) },
    work: f.on({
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
    }),
  })
}
