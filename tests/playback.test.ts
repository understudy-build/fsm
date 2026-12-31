import { expect, it } from "vitest"

import { playback, type Video } from "../examples/playback.js"
import * as f from "../src/index.js"
import * as r from "../src/resources.js"
import { simulate } from "../src/verify.js"

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

/** Only the element is fake: it settles `play()` when told to. */
function element() {
  const plays: PromiseWithResolvers<void>[] = []
  const video: Video = {
    currentTime: 0,
    pause: () => {},
    play() {
      plays.push(Promise.withResolvers<void>())
      return plays.at(-1)!.promise
    },
  }
  return { video, plays }
}

it("starts a video that comes later where the user already went", async () => {
  const slot = r.slot<Video>()
  const app = f.actor(playback, { resources: { video: slot } })
  app.attempt("seek", 30)
  app.attempt("play")
  const { video, plays } = element()
  slot.attach(video)
  expect([video.currentTime, plays.length]).toEqual([30, 1])
  plays[0]!.resolve()
  await tick()
  expect(app.get()).toEqual({ state: "playing", data: { at: 30 } })
})

it("lets the user try again after the browser refused to play", async () => {
  const { video, plays } = element()
  const app = f.actor(playback, { resources: { video: r.slot(video) } })
  app.attempt("play")
  plays[0]!.reject(new Error("NotAllowedError"))
  await tick()
  expect(app.get().state).toBe("blocked")
  app.attempt("play")
  plays[1]!.resolve()
  await tick()
  expect(app.get().state).toBe("playing")
})

it("does not play a video that comes after the user paused", () => {
  const slot = r.slot<Video>()
  const app = f.actor(playback, { resources: { video: slot } })
  app.attempt("play")
  app.attempt("pause")
  const { video, plays } = element()
  slot.attach(video)
  expect(plays).toEqual([])
})

it("simulates a play that waits for its video", () => {
  const run = simulate(playback)
  run.withdraw("video")
  run.send("play")
  run.send("seek", 5)
  expect(run.pending).toEqual([])
  run.lend("video")
  expect(run.pending.map(({ name }) => name)).toEqual(["begin"])
  run.job("begin").resolve()
  expect(run.get()).toEqual({ state: "playing", data: { at: 5 } })
  expect(simulate(playback, run.trace).get()).toEqual(run.get())
})
