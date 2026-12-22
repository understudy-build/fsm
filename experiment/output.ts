import * as f from "@local/fsm"
import { emit, when } from "@local/fsm/workflow"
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
