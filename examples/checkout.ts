import * as f from "../src/index.js"

const price = f.state(({ amount }: { amount: number }) => ({ amount }))
const approval = f.machine("asking", {
  asking: { approve: "approved", reject: "denied" },
  approved: price({}),
  denied: {},
})

export const checkout = f.machine("review", {
  review: {
    approval: f.child(approval, {
      done: { approved: "paid", denied: "closed" },
    }),
    cancel: "closed",
  },
  paid: price({}),
  closed: { retry: "review" },
})

export function openCheckout() {
  return f.actor(checkout).start()
}
