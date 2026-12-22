import * as f from "../src/index.js"
import { join } from "../src/compose.js"

const side = f.machine("open", {
  open: { finish: "closed" },
  closed: f.state<{ bytes: number }>(),
})

type Closed = f.DataOf<typeof side, "closed">
export const socket = f.machine("connected", {
  connected: {
    io: join({ reader: [side, "closed"], writer: [side, "closed"] }, "released"),
    cancel: "cancelled",
  },
  released: f.state<{ reader: Closed; writer: Closed }>(),
  cancelled: { retry: "connected" },
})
