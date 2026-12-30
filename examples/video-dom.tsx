/** @jsxImportSource @understudy-build/fsm/dom */
import { machine } from "@understudy-build/fsm/dom"

import { play, player } from "./video.js"

export function VideoPlayer({ src, title }: { src: string; title: string }) {
  let video: HTMLVideoElement
  let toolbar: HTMLDivElement
  let position: HTMLInputElement
  const view = machine(player, {
    watch: { playback: (_, channel) => play(video, channel) },
    children: {
      controls: {
        initial: () => (toolbar.contains(document.activeElement) ? "pinned" : "visible"),
      },
    },
  })
  return (
    <section aria-label={title} onPointermove={() => view.children.controls?.send.wake?.()}>
      <video
        src={src}
        aria-label={title}
        playsInline
        preload="metadata"
        ref={(node) => {
          video = node
        }}
        onDurationchange={() => {
          position.max = String(video.duration)
          position.disabled = !Number.isFinite(video.duration)
        }}
        onTimeupdate={() => {
          position.valueAsNumber = video.currentTime
        }}
      />
      <output>
        {view.match({
          paused: () => "Paused",
          starting: () => "Starting…",
          playing: () => "Playing",
          buffering: () => "Buffering…",
          blocked: () => "Playback blocked",
          ended: () => "Ended",
          failed: () => "Playback failed",
        })}
      </output>
      <div
        role="group"
        aria-label="Playback"
        ref={(node) => {
          toolbar = node
        }}
        onFocusin={() => view.children.controls?.send.focus?.()}
        onFocusout={({ relatedTarget }) => {
          if (!(relatedTarget instanceof Node && toolbar.contains(relatedTarget)))
            view.children.controls?.send.blur?.()
        }}
        style={
          view.children.controls?.state === "hidden" ? "opacity:0;pointer-events:none" : "opacity:1"
        }
      >
        <button onClick={view.send.play ?? view.send.pause ?? view.send.replay ?? view.send.retry}>
          {view.send.play
            ? "Play"
            : view.send.pause
              ? "Pause"
              : view.send.replay
                ? "Replay"
                : "Retry"}
        </button>
        <input
          ref={(node) => {
            position = node
          }}
          type="range"
          disabled
          aria-label="Position in seconds"
          step="any"
          onInput={(event) => {
            video.currentTime = event.currentTarget.valueAsNumber
          }}
        />
      </div>
    </section>
  )
}
