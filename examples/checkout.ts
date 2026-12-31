import * as f from "@understudy-build/fsm"

const approval = f.machine("asking", {
  asking: { approve: "approved", reject: "denied" },
  approved: f.data<{ amount: number }>,
  denied: {},
})

export const checkout = f.machine("review", {
  review: {
    approval: f.child(approval, {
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
