import * as f from "../src/index.js"

type Invoice = { invoice: string }
export type Payment = f.Cases<{
  idle: void
  paying: Invoice
  confirming: Invoice
  redirecting: Invoice
}>
type Event = f.Cases<{ pay: Invoice; cancel: void }>
type Charge = "paid" | "challenged"
type Confirmation = f.Cases<{ paid: void; redirect: { url: string } }>

export const isPaymentBusy = (state: Payment) => state._tag === "paying" || state._tag === "confirming"

const fail = f.to("idle", (_, error: unknown) => f.emit({}, { _tag: "payFailed", error }))

export const paymentMachine = f.machine<{
  state: Payment
  event: Event
}>()({
  initial: "idle",
  states: {
    idle: { pay: f.to("paying", (_, { invoice }) => ({ invoice })) },
    paying: {
      cancel: "idle",
      pay: f.task<Charge>()({
        match: { paid: "idle", challenged: f.to("confirming", ({ invoice }) => ({ invoice })) },
        input: "invoice",
        fail,
      }),
    },
    confirming: {
      cancel: "idle",
      confirm: f.task<Confirmation>()({
        match: {
          paid: "idle",
          redirect: f.to("redirecting", ({ invoice }, result) => f.emit({ invoice }, result)),
        },
        input: "invoice",
        fail,
      }),
    },
    redirecting: { reset: f.after(10_000, "idle") },
  },
})

export type PaymentDeps = f.TasksOf<typeof paymentMachine>
type Options = {
  redirect: (url: string) => void
  payFailed: (error: unknown) => void
  clock?: f.Clock
}

export function createPayment(tasks: PaymentDeps, { redirect, payFailed, ...options }: Options) {
  return f.actor(paymentMachine, {
    ...options,
    onOutput: {
      redirect: ({ url }) => redirect(url),
      payFailed: ({ error }) => payFailed(error),
    },
    tasks,
  })
}
