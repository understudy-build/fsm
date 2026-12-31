import * as f from "@understudy-build/fsm"

const side = f.machine("open", {
  open: { finish: "closed" },
  closed: f.data<{ bytes: number }>,
})

export const socket = f.machine("connected", {
  connected: {
    io: f.join({ reader: [side, "closed"], writer: [side, "closed"] }, "released"),
    cancel: "cancelled",
  },
  released: {},
  cancelled: { retry: "connected" },
})
