import { useMachine } from "@understudy-build/fsm/react"
import { useRef, useState } from "react"

import { play, player } from "./video.js"

type Video = { src: string; title: string }

export function VideoPlayer(props: Video) {
  return <Clip key={props.src} {...props} />
}

function Clip({ src, title }: Video) {
  const video = useRef<HTMLVideoElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const [duration, setDuration] = useState(0)
  const [position, setPosition] = useState(0)
  const view = useMachine(player, {
    watch: { playback: (_, channel) => play(video.current!, channel) },
    children: {
      controls: {
        // Resuming after a stall can leave focus inside the controls.
        initial: () => (toolbar.current?.contains(document.activeElement) ? "pinned" : "visible"),
      },
    },
  })

  const bar = view.children.controls
  const wake = () => bar?.send.wake?.()
  const hidden = bar?.state === "hidden"
  const { play: start, pause, replay, retry } = view.send
  const press = start ?? pause ?? replay ?? retry
  const status = view.match({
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
        onFocus={() => bar?.send.focus?.()}
        onBlur={({ currentTarget, relatedTarget }) => {
          if (!currentTarget.contains(relatedTarget)) bar?.send.blur?.()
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
