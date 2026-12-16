import * as f from "../src/index.js"

const side = f.machine("open", {
  open: { finish: "closed" },
  closed: f.state<{ bytes: number }>()({}),
})

type Closed = Extract<f.StateOf<typeof side>, { _tag: "closed" }>
export const socket = f.machine("connected", {
  connected: {
    io: f.join({ reader: [side, "closed"], writer: [side, "closed"] }, "released"),
    cancel: "cancelled",
  },
  released: f.state<{ reader: Closed; writer: Closed }>()({}),
  cancelled: { retry: "connected" },
})
