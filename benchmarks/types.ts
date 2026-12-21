import * as f from "@local/fsm"

export const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<{ query: string }>()({
    search: "loading",
    cancel: "idle",
    lookup: f.task<string[]>()({
      input: "query",
      done: f.to("ready", ({ query }, results) => ({ query, results })),
      fail: f.to("failed", ({ query }, cause) => ({ query, cause })),
    }),
  }),
  ready: f.state<{ query: string; results: string[] }>()({ search: "loading" }),
  failed: f.state<{ query: string; cause: unknown }>()({
    search: "loading",
    retry: f.to("loading", ({ query }) => ({ query })),
  }),
})

export function start(lookup: (query: string, signal: AbortSignal) => Promise<string[]>) {
  const app = f
    .actor(search, { tasks: { lookup: (query, { signal }) => lookup(query, signal) } })
    .start()
  app.at("idle")?.search({ query: "lake" })
  const view = f.observe(app)
  const label = () =>
    view.get().match({
      idle: () => "Search",
      loading: ({ state }) => state.query,
      ready: ({ state }) => state.results.join(", "),
      failed: ({ state }) => `Could not find ${state.query}`,
    })
  return { app, label }
}
