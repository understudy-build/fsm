import * as p from "../src/index.js"

// One play request stays alive across stalls. Leaving the group cancels it.
export const active = p.group(
  {
    starting: { playing: "playing", waiting: "buffering" },
    playing: { waiting: "buffering" },
    buffering: { playing: "playing" },
  },
  { pause: "paused", ended: "ended", denied: "blocked", error: "failed" },
)

export const player = p.machine({
  initial: "paused",
  internal: ["playing", "waiting", "ended", "denied", "error"],
  states: {
    paused: { play: "starting" },
    ...active.states,
    ended: { replay: "starting" },
    blocked: { play: "starting" },
    failed: { retry: "starting" },
  },
})

export const controls = p.machine("visible", {
  visible: { wake: "visible", focus: "pinned", [p.after]: [2_500, "hidden"] },
  hidden: { wake: "visible", focus: "pinned" },
  pinned: { blur: "visible" },
})

type Playback = p.Scope<p.StateOf<typeof player>, p.EventOf<typeof player>>

export function play(video: HTMLVideoElement, { signal, send }: Playback) {
  if (video.error) video.load()
  if (video.ended) video.currentTime = 0

  for (const event of ["playing", "waiting", "ended", "error"] as const) {
    video.addEventListener(event, () => send(event), { signal })
  }
  video.addEventListener(
    "pause",
    () => {
      // A previous pause may arrive after the next play request.
      if (video.paused) send(video.ended ? "ended" : "pause")
    },
    { signal },
  )

  // Only the playing event confirms playback. A rejection belongs to this watch.
  void video.play().catch((cause: unknown) => {
    send(cause instanceof DOMException && cause.name === "NotAllowedError" ? "denied" : "error")
  })
  return () => video.pause()
}
