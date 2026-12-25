import * as f from "@understudy-build/fsm"

const loading = {
  lookup: f.task({ done: "ready", fail: "failed" }),
  audit: f.task({ done: f.stay(() => {}), fail: "failed" }),
}
export const parallel = f.machine("idle", {
  idle: { search: "loading" },
  loading,
  ready: {},
  failed: {},
})
export const guarded = f.machine("idle", {
  idle: {
    search: f.to("busy", (_, { city }: { city: string }) => (city ? { city } : f.refuse("empty"))),
  },
  busy: f.on(f.data<{ city: string }>, {
    change: f.stay((_, { city }: { city: string }) => ({ city })),
    lookup: f.task({ input: "city", done: "ready", fail: "failed" }),
  }),
  ready: {},
  failed: {},
})
