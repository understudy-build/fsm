import * as f from "../src/index.js"
import { emit } from "../src/workflow.js"

type State = {
  idle: void
  loading: { query: string; received: number }
  ready: { query: string; hits: readonly string[] }
  failed: { query: string; error: "timeout" | "offline" }
}
type Query = { query: string }
type Event = {
  search: Query
  cancel: void
  retry: void
}

function begin(query: string) {
  return query ? { query, received: 0 } : f.refuse("empty")
}

const submit = { search: f.to("loading", (_, { query }: Query) => begin(query.trim())) }

export const search = f.machine<{ state: State; event: Event }>()({
  initial: "idle",
  states: {
    idle: submit,
    loading: {
      search: f.to("loading", (current, { query }) => {
        const text = query.trim()
        return text === current.query ? f.refuse("pending") : begin(text)
      }),
      cancel: "idle",
      fetch: f.task<readonly string[], number>()({
        input: "query",
        each: f.stay(({ query }, received) => ({ query, received })),
        done: f.to("ready", ({ query }, hits) => emit({ query, hits }, { type: "record", query })),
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
