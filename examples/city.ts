import * as f from "../src/index.js"

export const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<{ city: string }>().pick(["city"])({
    search: "loading",
    lookup: f.task({ input: "city", done: "ready", fail: "failed" }),
  }),
  ready: f.state<{ place: string }>().pick(["place"])({ search: "loading" }),
  failed: { search: "loading" },
})
