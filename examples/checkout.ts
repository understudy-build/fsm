import * as f from "../src/index.js"
import { child } from "../src/compose.js"

const price = f.state<{ amount: number }>()
const approval = f.machine("asking", {
  asking: { approve: "approved", reject: "denied" },
  approved: price,
  denied: {},
})

export const checkout = f.machine("review", {
  review: {
    approval: child(approval, {
      done: { approved: "paid", denied: "closed" },
    }),
    cancel: "closed",
  },
  paid: price,
  closed: { retry: "review" },
})

export function openCheckout() {
  return f.actor(checkout)
}
