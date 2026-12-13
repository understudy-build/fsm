import { machine, to, stay, task, after, request, state, type Cases } from "../src/index.js"

// The corpus version keeps one empty price slot. Zero is a valid quote.
export const desk = machine<{
  state: Cases<{ open: { price: number | null; receipt: number | null } }>
  event: Cases<{ quote: { amount: number }; timeout: void; checkout: void }>
}>()({
  initial: { _tag: "open", price: null, receipt: null },
  internal: ["quote", "timeout"],
  states: {
    open: {
      quote: stay(({ price, receipt }, { amount }) => ({ price: price ?? amount, receipt })),
      timeout: stay(({ price, receipt }) => ({ price: price ?? 12, receipt })),
      checkout: stay(({ price, receipt }) => ({ price, receipt: receipt ?? price })),
    },
  },
})

// Checkout is only available after a price wins. Failure leaves the original deadline running.
const price = state({ price: "number" })
const quote = request<number>()

export const checkout = machine("waiting", {
  waiting: {
    [task]: quote({
      done: to("priced", (_, price) => ({ price })),
      fail: stay(() => ({})),
    }),
    [after]: [2_000, to("priced", () => ({ price: 12 }))],
  },
  priced: price({ checkout: to("charged", ({ price }) => ({ price })) }),
  charged: price({}),
})
