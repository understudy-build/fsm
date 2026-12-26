import * as f from "@understudy-build/fsm"
import { join } from "@understudy-build/fsm/compose"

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
