import * as f from "@local/fsm"

export function start(fetcher: (signal: AbortSignal) => Promise<string>) {
  const request = f.machine("idle", {
    idle: { load: "loading" },
    loading: {
      cancel: "idle",
      request: f.task<string>()({
        done: f.to("ready", (_, body) => ({ body })),
        fail: "failed",
      }),
    },
    ready: f.state<{ body: string }>()({}),
    failed: {},
  })
  return f.actor(request, { tasks: { request: (_, { signal }) => fetcher(signal) } }).start()
}
