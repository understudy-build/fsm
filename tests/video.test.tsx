import { act, cleanup, fireEvent, render, within } from "@testing-library/react"
// @vitest-environment happy-dom
import * as React from "react"
import { afterEach, expect, expectTypeOf, it, vi } from "vitest"

import { VideoPlayer } from "../examples/video-react.js"
import { player } from "../examples/video.js"
import * as f from "../src/index.js"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function mount() {
  const clip = (src: string) => (
    <React.StrictMode>
      <VideoPlayer src={src} title="Field notes" />
    </React.StrictMode>
  )
  const view = render(clip("first.mp4"))
  const region = within(view.getByRole("region", { name: "Field notes" }))
  const video = region.getByLabelText<HTMLVideoElement>("Field notes")
  return {
    video,
    status: () => view.getByRole("status").textContent,
    click: (name: string) => fireEvent.click(view.getByRole("button", { name })),
    replace: () => view.rerender(clip("second.mp4")),
    ...view,
  }
}

it("keeps browser notifications out of the public controls", () => {
  const app = f.actor(player, { watch: { playback: () => {} } })
  expectTypeOf<f.EventOf<typeof app>["type"]>().toEqualTypeOf<
    "play" | "pause" | "replay" | "retry"
  >()
  expect(Object.keys(app.view.send)).toEqual(["play"])
  app.attempt("play")
  expect(Object.keys(app.view.send)).toEqual(["pause"])
  app.stop()
})

it("waits for playing and ignores a late play rejection from an earlier visit", async () => {
  const { video, click, status } = mount()
  const first = Promise.withResolvers<void>()
  vi.spyOn(video, "play").mockReturnValueOnce(first.promise)
  click("Play")
  expect(status()).toBe("Starting…")
  click("Pause")
  fireEvent.playing(video)
  expect(status()).toBe("Paused")
  click("Play")
  expect(status()).toBe("Playing")
  await act(async () => first.reject(new DOMException("Interrupted", "AbortError")))
  expect(status()).toBe("Playing")
})

it("keeps one play request across stalls and respects a pause during a seek", () => {
  const { video, click, status, getByRole } = mount()
  vi.spyOn(video, "duration", "get").mockReturnValue(120)
  fireEvent.durationChange(video)
  const play = vi.spyOn(video, "play")
  click("Play")
  fireEvent.waiting(video)
  expect(status()).toBe("Buffering…")
  fireEvent.playing(video)
  expect(status()).toBe("Playing")
  expect(play).toHaveBeenCalledTimes(1)
  fireEvent.change(getByRole("slider", { name: "Position in seconds" }), {
    target: { value: "42" },
  })
  expect(video.currentTime).toBe(42)
  fireEvent.waiting(video)
  click("Pause")
  expect(video.paused).toBe(true)
  fireEvent.playing(video)
  expect(status()).toBe("Paused")
})

it("distinguishes blocked playback from a media failure and replays from zero", async () => {
  const { video, click, status } = mount()
  vi.spyOn(video, "play").mockRejectedValueOnce(new DOMException("Denied", "NotAllowedError"))
  await act(async () => {
    click("Play")
  })
  expect(status()).toContain("Playback blocked")
  click("Play")
  fireEvent.error(video)
  expect(status()).toBe("Could not play this video.")
  click("Retry")
  expect(status()).toBe("Playing")
  video.currentTime = 90
  vi.spyOn(video, "ended", "get").mockReturnValue(true)
  act(() => video.pause())
  expect(status()).toBe("Ended")
  click("Replay")
  expect(video.currentTime).toBe(0)
  expect(status()).toBe("Playing")
})

it("reveals controls on activity and keeps them visible during keyboard focus or buffering", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const { video, click, status, getByRole } = mount()
  click("Play")
  const controls = getByRole("group", { name: "Playback" })
  const pause = getByRole("button", { name: "Pause" })
  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms)
    })
  advance(2000)
  fireEvent.pointerMove(video)
  advance(500)
  expect(controls.style.opacity).toBe("1")
  advance(2000)
  expect(controls.style.opacity).toBe("0")
  act(() => pause.focus())
  advance(2500)
  expect(controls.style.opacity).toBe("1")
  fireEvent.waiting(video)
  fireEvent.playing(video)
  advance(2500)
  expect(controls.style.opacity).toBe("1")
  expect(status()).toBe("Playing")
  act(() => pause.blur())
  advance(2500)
  expect(controls.style.opacity).toBe("0")
  fireEvent.waiting(video)
  expect(controls.style.opacity).toBe("1")
})

it("detaches a pending source on replacement and pauses the current source on unmount", async () => {
  const { video, click, status, replace, unmount, getByRole } = mount()
  const old = Promise.withResolvers<void>()
  vi.spyOn(video, "play").mockReturnValueOnce(old.promise)
  const pause = vi.spyOn(video, "pause")
  click("Play")
  replace()
  expect(pause).toHaveBeenCalledOnce()
  expect(status()).toBe("Paused")
  const next = within(getByRole("region")).getByLabelText<HTMLVideoElement>("Field notes")
  click("Play")
  fireEvent.ended(video)
  await act(async () => old.reject(new Error("Old source failed")))
  expect(status()).toBe("Playing")
  unmount()
  expect(next.paused).toBe(true)
})

it("handles duplicate playing and waiting events without throwing or resetting controls", () => {
  const { video, click, status, getByRole } = mount()
  click("Play")
  const controls = getByRole("group", { name: "Playback" })
  const pause = getByRole("button", { name: "Pause" })
  act(() => pause.focus())
  fireEvent.playing(video)
  fireEvent.playing(video)
  expect(status()).toBe("Playing")
  expect(controls.style.opacity).toBe("1")
  fireEvent.waiting(video)
  fireEvent.waiting(video)
  expect(status()).toBe("Buffering…")
})
