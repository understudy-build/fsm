import * as f from "@understudy-build/fsm"

// The single-row version keeps one empty price slot. Zero is a valid quote.
export const desk = f.machine<{
  state: { open: { price: number | null; receipt: number | null } }
  event: { quote: { amount: number }; timeout: void; checkout: void }
}>()({
  initial: { state: "open", data: { price: null, receipt: null } },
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
const price = f.data<{ price: number }>

export const checkout = f.machine("waiting", {
  waiting: {
    quote: f.task(f.data<number>, {
      done: f.to("priced", (_, price) => ({ price })),
      fail: f.stay(() => {}),
    }),
    deadline: f.after(
      2_000,
      f.to("priced", () => ({ price: 12 })),
    ),
  },
  priced: f.on(price, { checkout: f.to("charged", ({ price }) => ({ price })) }),
  charged: price,
})
