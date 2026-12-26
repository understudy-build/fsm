import * as f from "@understudy-build/fsm"
import { emit } from "@understudy-build/fsm/workflow"

type Query = { query: string }
type Hits = readonly string[]

function reset({ query }: Query) {
  return { query, received: 0 }
}

function begin({ query }: Query, current?: string) {
  const text = query.trim()
  if (!text) return f.refuse("empty")
  if (text === current) return f.refuse("pending")
  return reset({ query: text })
}

const submit = { search: f.to("loading", (_, input: Query) => begin(input)) }

export const search = f.machine("idle", {
  idle: submit,
  // TypeScript infers { query: string; received: number } and excludes both refusals.
  loading: f.on(f.returns(begin), {
    search: f.to("loading", ({ query }, input: Query) => begin(input, query)),
    cancel: "idle",
    fetch: f.task(
      { result: f.data<Hits>, progress: f.data<number> },
      {
        input: "query",
        each: f.stay(({ query }, received) => ({ query, received })),
        done: f.to("ready", ({ query }, hits) => emit({ query, hits }, { type: "record", query })),
        fail: f.to("failed", ({ query }) => ({ query, error: "offline" })),
      },
    ),
    deadline: f.after(
      5_000,
      f.to("failed", ({ query }) => ({ query, error: "timeout" })),
    ),
  }),
  // TypeScript infers { readonly query: string; readonly hits: Hits } from emit's first argument.
  ready: submit,
  // The failure and deadline mappers give error the union "offline" | "timeout".
  failed: {
    ...submit,
    retry: f.to("loading", reset),
  },
})

export type Lookup = (
  query: string,
  options: { signal: AbortSignal; progress: (received: number) => void },
) => Promise<Hits>

export function searchBox(lookup: Lookup, record: (query: string) => void) {
  return f.actor(search, {
    onOutput: ({ query }) => record(query),
    tasks: {
      fetch: (query, { signal, push }) => lookup(query, { signal, progress: push }),
    },
  })
}
