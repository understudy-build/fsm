import * as f from "@understudy-build/fsm"

export const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.on(f.data<{ city: string }>, {
    search: f.to("loading"),
    cancel: "idle",
    lookup: f.task({ input: "city", done: "ready", fail: "failed" }),
  }),
  ready: f.on(f.data<{ place: string }>, { search: "loading" }),
  failed: { search: "loading" },
})
