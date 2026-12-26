import * as f from "@understudy-build/fsm"
import { parallel } from "@understudy-build/fsm/compose"

type Clip = { at: number }
const clip = f.data<Clip>
const keep = (current: Clip) => current
const seek = f.stay((_: Clip, at: number) => ({ at }))

export const playback = f.machine(
  { state: "paused", data: { at: 0 } },
  {
    paused: f.on(clip, { play: f.to("playing", keep), seek }),
    playing: f.on(clip, { pause: f.to("paused", keep), stall: f.to("buffering", keep), seek }),
    buffering: f.on(clip, { pause: f.to("paused", keep), ready: f.to("playing", keep), seek }),
  },
)

const again = f.to("visible")
export const controls = f.machine("pinned", {
  pinned: { play: "visible" },
  visible: { move: again, seek: again, pause: "pinned", hide: f.after(3_000, "hidden") },
  hidden: { move: "visible", seek: "visible", pause: "pinned" },
})

/** The video and the controls over it. Both hear play, pause and seek, and move in one commit. */
export const player = f.machine("on", { on: parallel({ playback, controls }) })
