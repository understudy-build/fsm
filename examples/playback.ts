import * as f from "@understudy-build/fsm"
import { group } from "@understudy-build/fsm/compose"

/** The part of a video element that this machine uses. */
export type Video = {
  readonly play: () => Promise<void>
  readonly pause: () => void
  currentTime: number
}

type Position = { readonly at: number }

const video = f.resource("video", f.data<Video>)
const same = (position: Position) => position
const halt = f.to("paused", (position: Position) => f.start("halt", position))

/** `play()` answers later and can be refused, so a state owns it. Pause and seek answer at once. */
export const playback = f.machine(
  { state: "paused", data: { at: 0 } },
  {
    on: group(
      {
        paused: f.on(f.data<Position>, {
          play: f.to("starting", same),
          // A video that is not there does not play either.
          halt: video.call((video) => video.pause(), { unavailable: "ignore" }),
        }),
        starting: f.on(f.data<Position>, {
          begin: video.run(
            (video, { input }) => {
              // The user can seek before there is a video.
              video.currentTime = input.at
              return video.play()
            },
            {
              // A seek changes the position and asks for no other play.
              key: () => 0,
              done: f.to("playing", same),
              fail: f.to("blocked", same),
            },
          ),
          pause: halt,
        }),
        playing: f.on(f.data<Position>, { pause: halt }),
        blocked: f.on(f.data<Position>, { play: f.to("starting", same) }),
      },
      {
        seek: f.stay((_: Position, at: number) => f.start({ jump: at }, { at })),
        jump: video.call((video, { input }) => void (video.currentTime = input), {
          input: f.data<number>,
          unavailable: "ignore",
        }),
      },
    ),
  },
)
