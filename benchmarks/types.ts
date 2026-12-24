import * as f from "@understudy-build/fsm"
import { observe } from "@understudy-build/fsm/compose"

export const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.on(f.data<{ query: string }>, {
    search: f.to("loading"),
    cancel: "idle",
    lookup: f.task(f.data<string[]>, {
      input: "query",
      done: f.to("ready", ({ query }, results) => ({ query, results })),
      fail: f.to("failed", ({ query }, cause) => ({ query, cause })),
    }),
  }),
  ready: f.on(f.data<{ query: string; results: string[] }>, { search: "loading" }),
  failed: f.on(f.data<{ query: string; cause: unknown }>, {
    search: "loading",
    retry: f.to("loading", ({ query }) => ({ query })),
  }),
})

export function start(lookup: (query: string, signal: AbortSignal) => Promise<string[]>) {
  const app = f.actor(search, { tasks: { lookup: (query, { signal }) => lookup(query, signal) } })
  app.view.send.search?.({ query: "lake" })
  const view = observe(app)
  const label = () =>
    view.get().match({
      idle: () => "Search",
      loading: ({ data }) => data.query,
      ready: ({ data }) => data.results.join(", "),
      failed: ({ data }) => `Could not find ${data.query}`,
    })
  return { app, label }
}
