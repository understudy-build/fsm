import * as f from "../src/index.js"

// The corpus version keeps one empty price slot. Zero is a valid quote.
export const desk = f.machine<{
  state: f.Cases<{ open: { price: number | null; receipt: number | null } }>
  event: f.Cases<{ quote: { amount: number }; timeout: void; checkout: void }>
}>()({
  initial: { _tag: "open", price: null, receipt: null },
  internal: ["quote", "timeout"],
  states: {
    open: {
      quote: f.stay(({ price, receipt }, { amount }) => ({ price: price ?? amount, receipt })),
      timeout: f.stay(({ price, receipt }) => ({ price: price ?? 12, receipt })),
      checkout: f.stay(({ price, receipt }) => ({ price, receipt: receipt ?? price })),
    },
  },
})

// Checkout is only available after a price wins. Failure leaves the original deadline running.
const price = f.state({ price: "number" })
const quote = f.request<number>()

export const checkout = f.machine("waiting", {
  waiting: {
    [f.task]: quote({
      done: f.to("priced", (_, price) => ({ price })),
      fail: f.stay(() => ({})),
    }),
    [f.after]: [2_000, f.to("priced", () => ({ price: 12 }))],
  },
  priced: price({ checkout: f.to("charged", ({ price }) => ({ price })) }),
  charged: price({}),
})
