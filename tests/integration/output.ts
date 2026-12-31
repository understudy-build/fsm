import * as f from "@understudy-build/fsm"
export const timed = f.machine("idle", {
  idle: {
    init: f.when(
      () => true,
      f.to("ready", () => f.emit(undefined, { type: "loaded" })),
    ),
  },
  ready: {
    timeout: f.after(
      20,
      f.to("expired", () => f.emit(undefined, { type: "expired" })),
    ),
  },
  expired: {},
})
