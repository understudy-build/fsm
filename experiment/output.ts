import * as f from "@local/fsm"
import { emit } from "@local/fsm/output"
export const timed = f.machine("idle", {
  idle: {
    init: f.when(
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
