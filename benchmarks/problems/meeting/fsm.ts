import * as f from "@understudy-build/fsm"
import { watch } from "@understudy-build/fsm/activities"

import type { Device, Meeting, Services } from "./spec.js"

type Room = {
  online: boolean
  mic: boolean
  camera: boolean
  screen: string | null
  picking: boolean
  recording: boolean
}
const tracks = ({ mic, camera, screen }: Room) => [
  ...(mic ? ["mic"] : []),
  ...(camera ? ["camera"] : []),
  ...(screen === null ? [] : [screen]),
]

const meeting = f.machine(
  {
    state: "joined",
    data: {
      online: true,
      mic: true,
      camera: false,
      screen: null,
      picking: false,
      recording: false,
    },
  },
  {
    joined: f.on(f.data<Room>, {
      toggle: f.stay((room, device: Device) => ({ ...room, [device]: !room[device] })),
      drop: f.stay((room) => ({ ...room, online: false })),
      reconnect: f.stay((room) => ({ ...room, online: true })),
      record: f.stay((room) => ({ ...room, recording: true })),
      stopRecording: f.stay((room) => ({ ...room, recording: false })),
      share: f.stay((room) =>
        room.screen === null ? { ...room, picking: true } : f.refuse("sharing"),
      ),
      stopShare: f.stay((room) => ({ ...room, picking: false, screen: null })),
      publish: watch()((room: Room) => (room.online ? tracks(room) : []), {}),
      capture: watch({ when: ({ recording }: Room) => recording, key: () => 0 }),
      pick: f.task(f.data<string>, {
        when: ({ picking }) => picking,
        key: () => 0,
        done: f.stay((room, screen) => ({ ...room, picking: false, screen })),
        fail: f.stay((room) => ({ ...room, picking: false })),
      }),
    }),
  },
)

export function create({ publish, record, pick }: Services): Meeting {
  const app = f.actor(meeting, {
    tasks: { pick: (_, { signal }) => pick(signal) },
    watch: {
      publish: (track, { signal }) => publish(track, signal),
      capture: (_, { signal }) => record(signal),
    },
  })
  const { send } = app.view
  return {
    toggle: (device) => void send.toggle(device),
    share: () => void send.share(),
    stopShare: () => void send.stopShare(),
    record: () => void send.record(),
    stopRecording: () => void send.stopRecording(),
    drop: () => void send.drop(),
    reconnect: () => void send.reconnect(),
    see() {
      const room = app.get().data
      const { online, picking, recording } = room
      return { online, tracks: tracks(room), picking, recording }
    },
    stop: () => app.stop(),
  }
}
