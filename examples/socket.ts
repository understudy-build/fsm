import { join } from "../src/compose.js"
import * as f from "../src/index.js"

const side = f.machine("open", {
  open: { finish: "closed" },
  closed: f.data<{ bytes: number }>,
})

export const socket = f.machine("connected", {
  connected: {
    io: join({ reader: [side, "closed"], writer: [side, "closed"] }, "released"),
    cancel: "cancelled",
  },
  released: {},
  cancelled: { retry: "connected" },
})
