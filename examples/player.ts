import * as f from "@understudy-build/fsm"
import { nest } from "@understudy-build/fsm/compose"

export const player = f.machine("paused", {
  paused: { play: "active" },
  active: nest("buffering", {
    buffering: { ready: "playing", timeout: f.after(4000, "failed") },
    playing: { wait: "buffering", seek: "seeking" },
    seeking: { ready: "playing", wait: "buffering" },
  })({ pause: "paused", finish: "ended", error: "failed" }),
  ended: { replay: "active" },
  failed: { retry: "active" },
})
