import { assign, createActor, fromCallback, fromPromise, setup, stateIn } from "xstate"

import type { Device, Meeting, Services } from "./spec.js"

export function create({ publish, record, pick }: Services): Meeting {
  const stream = (start: (track: string, signal: AbortSignal) => void) =>
    fromCallback<{ type: "none" }, string>(({ input }) => {
      const work = new AbortController()
      start(input, work.signal)
      return () => work.abort()
    })
  const meeting = setup({
    types: {
      context: {} as { screen: string | null },
      events: {} as
        | { type: "toggle"; device: Device }
        | { type: "share" }
        | { type: "stopShare" }
        | { type: "record" }
        | { type: "stopRecording" }
        | { type: "drop" }
        | { type: "reconnect" },
    },
    actors: {
      publish: stream(publish),
      record: stream((_, signal) => record(signal)),
      pick: fromPromise<string>(({ signal }) => pick(signal)),
    },
    guards: {
      online: stateIn({ network: "online" }),
      isMic: ({ event }) => event.type === "toggle" && event.device === "mic",
      isCamera: ({ event }) => event.type === "toggle" && event.device === "camera",
    },
  }).createMachine({
    context: { screen: null },
    type: "parallel",
    states: {
      network: {
        initial: "online",
        states: { online: { on: { drop: "offline" } }, offline: { on: { reconnect: "online" } } },
      },
      mic: {
        initial: "on",
        states: {
          off: { on: { toggle: { guard: "isMic", target: "on" } } },
          on: {
            on: { toggle: { guard: "isMic", target: "off" } },
            initial: "held",
            states: {
              held: { always: { guard: "online", target: "live" } },
              live: { invoke: { src: "publish", input: "mic" }, on: { drop: "held" } },
            },
          },
        },
      },
      camera: {
        initial: "off",
        states: {
          off: { on: { toggle: { guard: "isCamera", target: "on" } } },
          on: {
            on: { toggle: { guard: "isCamera", target: "off" } },
            initial: "held",
            states: {
              held: { always: { guard: "online", target: "live" } },
              live: { invoke: { src: "publish", input: "camera" }, on: { drop: "held" } },
            },
          },
        },
      },
      screen: {
        initial: "off",
        states: {
          off: { on: { share: "picking" } },
          picking: {
            invoke: {
              src: "pick",
              onDone: { target: "on", actions: assign({ screen: ({ event }) => event.output }) },
              onError: "off",
            },
            on: { stopShare: "off" },
          },
          on: {
            on: { stopShare: "off" },
            exit: assign({ screen: null }),
            initial: "held",
            states: {
              held: { always: { guard: "online", target: "live" } },
              live: {
                invoke: { src: "publish", input: ({ context }) => context.screen! },
                on: { drop: "held" },
              },
            },
          },
        },
      },
      recorder: {
        initial: "off",
        states: {
          off: { on: { record: "on" } },
          on: { invoke: { src: "record", input: "" }, on: { stopRecording: "off" } },
        },
      },
    },
  })

  const app = createActor(meeting).start()
  return {
    toggle: (device) => app.send({ type: "toggle", device }),
    share: () => app.send({ type: "share" }),
    stopShare: () => app.send({ type: "stopShare" }),
    record: () => app.send({ type: "record" }),
    stopRecording: () => app.send({ type: "stopRecording" }),
    drop: () => app.send({ type: "drop" }),
    reconnect: () => app.send({ type: "reconnect" }),
    see() {
      const room = app.getSnapshot()
      const { screen } = room.context
      return {
        online: room.matches({ network: "online" }),
        tracks: [
          ...(room.matches({ mic: "on" }) ? ["mic"] : []),
          ...(room.matches({ camera: "on" }) ? ["camera"] : []),
          ...(screen === null ? [] : [screen]),
        ],
        picking: room.matches({ screen: "picking" }),
        recording: room.matches({ recorder: "on" }),
      }
    },
    stop: () => void app.stop(),
  }
}
