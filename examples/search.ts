import { emit } from "../src/output.js"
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
  states: {
    idle: submit,
    loading: {
      ...submit,
      cancel: "idle",
      fetch: f.task<readonly string[], number>()({
        input: "query",
        each: f.stay(({ query }, received) => ({ query, received })),
        done: f.to("ready", ({ query }, hits) => emit({ query, hits }, { _tag: "record", query })),
        fail: f.to("failed", ({ query }) => ({ query, error: "offline" as const })),
      }),
      deadline: f.after(
        5_000,
        f.to("failed", ({ query }) => ({ query, error: "timeout" as const })),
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
    onOutput: ({ query }) => record(query),
    tasks: {
      fetch: (query, { signal, push }) => lookup(query, { signal, progress: push }),
    },
  })
}
