import { actor, after, emit, machine, refuse, stay, to, type Cases } from "../src/index.js"

export type State = Cases<{
  idle: void
  loading: { query: string; received: number }
  ready: { query: string; hits: readonly string[] }
  failed: { query: string; error: "timeout" | "offline" }
}>
type Event = Cases<{
  search: { query: string }
  cancel: void
  progress: { received: number }
  found: { hits: readonly string[] }
  failed: void
  retry: void
}>

function begin(state: State, { query }: Extract<Event, { _tag: "search" }>) {
  const text = query.trim()
  if (state._tag === "loading" && state.query === text) return refuse("pending")
  return text ? { query: text, received: 0 } : refuse("empty")
}

const submit = { search: to("loading", begin) }

export const search = machine<{ state: State; event: Event }>()({
  initial: "idle",
  internal: ["progress", "found", "failed"],
  states: {
    idle: submit,
    loading: {
      ...submit,
      cancel: "idle",
      progress: stay(({ query }, { received }) => ({ query, received })),
      found: to("ready", ({ query }, { hits }) => emit({ query, hits }, { _tag: "record", query })),
      failed: to("failed", ({ query }) => ({ query, error: "offline" })),
      [after]: [5_000, to("failed", ({ query }) => ({ query, error: "timeout" }))],
    },
    ready: submit,
    failed: { ...submit, retry: to("loading", ({ query }) => ({ query, received: 0 })) },
  },
})

export type Lookup = (
  query: string,
  options: { signal: AbortSignal; progress: (received: number) => void },
) => Promise<readonly string[]>

export function searchBox(lookup: Lookup, record: (query: string) => void) {
  return actor(search, {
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
