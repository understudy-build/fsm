import * as f from "../src/index.js"

const side = f.machine("open", {
  open: { finish: "closed" },
  closed: f.state(({ bytes }: { bytes: number }) => ({ bytes }))({}),
})

type Closed = Extract<f.StateOf<typeof side>, { _tag: "closed" }>
export const socket = f.machine("connected", {
  connected: {
    io: f.join({ reader: [side, "closed"], writer: [side, "closed"] }, "released"),
    cancel: "cancelled",
  },
  released: f.state(({ reader, writer }: { reader: Closed; writer: Closed }) => ({ reader, writer }))(
    {},
  ),
  cancelled: { retry: "connected" },
})
