import * as f from "@understudy-build/fsm"
import { watch, type WatchOf } from "@understudy-build/fsm/activities"
import { child, group } from "@understudy-build/fsm/compose"

export const controls = f.machine("visible", {
  visible: { wake: f.to("visible"), focus: "pinned", hide: f.after(2_500, "hidden") },
  hidden: { wake: "visible", focus: "pinned" },
  pinned: { blur: "visible" },
})

export type PlaybackEvent = "playing" | "waiting" | "pause" | "ended" | "denied" | "error"

export const player = f.machine("paused", {
  paused: { play: "starting" },
  // One play request stays alive across stalls. Leaving the group cancels it.
  active: group(
    {
      starting: {},
      playing: { controls: child(controls) },
      buffering: {},
    },
    {
      pause: "paused",
      playback: watch<PlaybackEvent>()({
        match: {
          playing: "playing",
          waiting: "buffering",
          pause: "paused",
          ended: "ended",
          denied: "blocked",
          error: "failed",
        },
      }),
    },
  ),
  ended: { replay: "starting" },
  blocked: { play: "starting" },
  failed: { retry: "starting" },
})

export function play(
  video: HTMLVideoElement,
  { signal, push }: Parameters<WatchOf<typeof player, "playback">>[1],
) {
  if (video.error) video.load()
  if (video.ended) video.currentTime = 0

  let last: PlaybackEvent | undefined
  for (const event of ["playing", "waiting", "ended", "error"] as const) {
    video.addEventListener(
      event,
      () => {
        // Browsers repeat these events. Entering playing again would reset the controls.
        if (event !== last) push((last = event))
      },
      { signal },
    )
  }
  video.addEventListener(
    "pause",
    () => {
      // A previous pause may arrive after the next play request.
      if (video.paused) push(video.ended ? "ended" : "pause")
    },
    { signal },
  )

  // Only the playing event confirms playback. A rejection belongs to this watch.
  void video.play().catch((cause: unknown) => {
    push(cause instanceof DOMException && cause.name === "NotAllowedError" ? "denied" : "error")
  })
  return () => video.pause()
}
