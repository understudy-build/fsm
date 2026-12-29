import { createActor, createAsyncLogic, createCallbackLogic, setup, types } from "xstate6"

import type { Device, Meeting, Services } from "./spec.js"

export function create({ publish, record, pick }: Services): Meeting {
  const stream = (start: (track: string, signal: AbortSignal) => void) =>
    createCallbackLogic<{ type: "none" }, string>(({ input }) => {
      const work = new AbortController()
      start(input, work.signal)
      return () => work.abort()
    })
  const meeting = setup({
    schemas: {
      context: types<{ online: boolean; screen: string | null }>(),
      events: {
        toggle: types<{ device: Device }>(),
        share: types<{}>(),
        stopShare: types<{}>(),
        record: types<{}>(),
        stopRecording: types<{}>(),
        drop: types<{}>(),
        reconnect: types<{}>(),
      },
    },
    actors: {
      publish: stream(publish),
      record: stream((_, signal) => record(signal)),
      pick: createAsyncLogic<string>({ run: ({ signal }) => pick(signal) }),
    },
  }).createMachine({
    context: { online: true, screen: null },
    type: "parallel",
    on: {
      drop: { context: { online: false } },
      reconnect: { context: { online: true } },
    },
    states: {
      mic: {
        initial: "on",
        states: {
          off: {
            on: { toggle: ({ event }) => (event.device === "mic" ? { target: "on" } : undefined) },
          },
          on: {
            on: { toggle: ({ event }) => (event.device === "mic" ? { target: "off" } : undefined) },
            initial: "held",
            states: {
              held: { always: ({ context }) => (context.online ? { target: "live" } : undefined) },
              live: {
                invoke: { src: "publish", input: "mic" },
                always: ({ context }) => (context.online ? undefined : { target: "held" }),
              },
            },
          },
        },
      },
      camera: {
        initial: "off",
        states: {
          off: {
            on: {
              toggle: ({ event }) => (event.device === "camera" ? { target: "on" } : undefined),
            },
          },
          on: {
            on: {
              toggle: ({ event }) => (event.device === "camera" ? { target: "off" } : undefined),
            },
            initial: "held",
            states: {
              held: { always: ({ context }) => (context.online ? { target: "live" } : undefined) },
              live: {
                invoke: { src: "publish", input: "camera" },
                always: ({ context }) => (context.online ? undefined : { target: "held" }),
              },
            },
          },
        },
      },
      screen: {
        initial: "off",
        states: {
          off: { on: { share: { target: "picking" } } },
          picking: {
            invoke: {
              src: "pick",
              onDone: ({ event }) => ({ target: "on", context: { screen: event.output } }),
              onError: { target: "off" },
            },
            on: { stopShare: { target: "off" } },
          },
          on: {
            on: { stopShare: { target: "off" } },
            exit: () => ({ context: { screen: null } }),
            initial: "held",
            states: {
              held: { always: ({ context }) => (context.online ? { target: "live" } : undefined) },
              live: {
                invoke: { src: "publish", input: ({ context }) => context.screen! },
                always: ({ context }) => (context.online ? undefined : { target: "held" }),
              },
            },
          },
        },
      },
      recorder: {
        initial: "off",
        states: {
          off: { on: { record: { target: "on" } } },
          on: {
            invoke: { src: "record", input: "" },
            on: { stopRecording: { target: "off" } },
          },
        },
      },
    },
  })

  const app = createActor(meeting).start()
  return {
    toggle: (device) => app.trigger.toggle({ device }),
    share: () => app.trigger.share(),
    stopShare: () => app.trigger.stopShare(),
    record: () => app.trigger.record(),
    stopRecording: () => app.trigger.stopRecording(),
    drop: () => app.trigger.drop(),
    reconnect: () => app.trigger.reconnect(),
    see() {
      const room = app.getSnapshot()
      const { online, screen } = room.context
      return {
        online,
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
