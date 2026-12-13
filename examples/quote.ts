import * as p from "../src/index.js"

// The corpus version keeps one empty price slot. Zero is a valid quote.
export const desk = p.machine<{
  state: p.Cases<{ open: { price: number | null; receipt: number | null } }>
  event: p.Cases<{ quote: { amount: number }; timeout: void; checkout: void }>
}>()({
  initial: { _tag: "open", price: null, receipt: null },
  internal: ["quote", "timeout"],
  states: {
    open: {
      quote: p.stay(({ price, receipt }, { amount }) => ({ price: price ?? amount, receipt })),
      timeout: p.stay(({ price, receipt }) => ({ price: price ?? 12, receipt })),
      checkout: p.stay(({ price, receipt }) => ({ price, receipt: receipt ?? price })),
    },
  },
})

// Checkout is only available after a price wins. Failure leaves the original deadline running.
const price = p.state({ price: "number" })
const quote = p.request<number>()

export const checkout = p.machine("waiting", {
  waiting: {
    [p.task]: quote({
      done: p.to("priced", (_, price) => ({ price })),
      fail: p.stay(() => ({})),
    }),
    [p.after]: [2_000, p.to("priced", () => ({ price: 12 }))],
  },
  priced: price({ checkout: p.to("charged", ({ price }) => ({ price })) }),
  charged: price({}),
})
