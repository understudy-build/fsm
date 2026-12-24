import { child } from "../src/compose.js"
import * as f from "../src/index.js"

const approval = f.machine("asking", {
  asking: { approve: "approved", reject: "denied" },
  approved: f.data<{ amount: number }>,
  denied: {},
})

export const checkout = f.machine("review", {
  review: {
    approval: child(approval, {
      done: { approved: "paid", denied: "closed" },
    }),
    cancel: "closed",
  },
  paid: {},
  closed: { retry: "review" },
})

export function openCheckout() {
  return f.actor(checkout)
}
