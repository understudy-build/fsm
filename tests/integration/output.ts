import * as f from "@understudy-build/fsm"
import { emit, when } from "@understudy-build/fsm/workflow"
export const timed = f.machine("idle", {
  idle: {
    init: when(
      () => true,
      f.to("ready", () => emit(undefined, { type: "loaded" })),
    ),
  },
  ready: {
    timeout: f.after(
      20,
      f.to("expired", () => emit(undefined, { type: "expired" })),
    ),
  },
  expired: {},
})
