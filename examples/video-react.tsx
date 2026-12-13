import { useRef, useState } from "react"
import * as f from "../src/index.js"
import { useMachine } from "../src/react.js"
import { active, controls, play, player } from "./video.js"

type Video = { src: string; title: string }

export function VideoPlayer(props: Video) {
  return <Clip key={props.src} {...props} />
}

function Clip({ src, title }: Video) {
  const video = useRef<HTMLVideoElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const [duration, setDuration] = useState(0)
  const [position, setPosition] = useState(0)
  const autoHide = f.child(controls, {
    as: "controls",
    // Resuming after a stall can leave focus inside the controls.
    initial: () =>
      toolbar.current?.contains(document.activeElement) ? { _tag: "pinned" } : controls.initial,
  })
  const { state, actions, children } = useMachine(player, {
    watch: f.across([{ from: active.tags, run: (_, scope) => play(video.current!, scope) }]),
    work: f.on({ playing: autoHide }),
  })

  const bar = children.controls
  const wake = () => bar?.actions.wake?.()
  const hidden = bar?.state._tag === "hidden"
  const { play: start, pause, replay, retry } = actions
  const press = start ?? pause ?? replay ?? retry
  const status = f.match(state, {
    paused: () => "Paused",
    starting: () => "Starting…",
    playing: () => "Playing",
    buffering: () => "Buffering…",
    ended: () => "Ended",
    blocked: () => "Playback blocked. Press Play to try again.",
    failed: () => "Could not play this video.",
  })

  return (
    <section aria-label={title} onPointerMove={wake} onPointerDown={wake}>
      <video
        ref={video}
        src={src}
        aria-label={title}
        playsInline
        preload="metadata"
        onDurationChange={({ currentTarget }) => setDuration(currentTarget.duration)}
        onTimeUpdate={({ currentTarget }) => setPosition(currentTarget.currentTime)}
      />
      <output>{status}</output>
      <div
        ref={toolbar}
        role="group"
        aria-label="Playback"
        onFocus={() => bar?.actions.focus?.()}
        onBlur={({ currentTarget, relatedTarget }) => {
          if (!currentTarget.contains(relatedTarget)) bar?.actions.blur?.()
        }}
        style={{ opacity: hidden ? 0 : 1, pointerEvents: hidden ? "none" : "auto" }}
      >
        <button type="button" onClick={() => press?.()}>
          {start ? "Play" : pause ? "Pause" : replay ? "Replay" : "Retry"}
        </button>
        {Number.isFinite(duration) && duration > 0 && !replay && !retry && (
          <input
            type="range"
            aria-label="Position in seconds"
            max={duration}
            step="any"
            value={position}
            onChange={({ currentTarget }) => {
              const seconds = currentTarget.valueAsNumber
              video.current!.currentTime = seconds
              setPosition(seconds)
            }}
          />
        )}
      </div>
    </section>
  )
}
