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
  tasks: { paying: Charge; confirming: Confirmation }
}>()({
  initial: "idle",
  states: {
    idle: { pay: f.to("paying", (_, { invoice }) => ({ invoice })) },
    paying: {
      cancel: "idle",
      [f.task]: {
        match: { paid: "idle", challenged: f.to("confirming", ({ invoice }) => ({ invoice })) },
        fail,
      },
    },
    confirming: {
      cancel: "idle",
      [f.task]: {
        match: {
          paid: "idle",
          redirect: f.to("redirecting", ({ invoice }, result) => f.emit({ invoice }, result)),
        },
        fail,
      },
    },
    redirecting: { [f.after]: [10_000, "idle"] },
  },
})

type Request = { signal: AbortSignal }
export type PaymentDeps = {
  pay: (invoice: string, options: Request) => Promise<Charge>
  confirm: (invoice: string, options: Request) => Promise<Confirmation>
}
type Options = {
  redirect: (url: string) => void
  payFailed: (error: unknown) => void
  clock?: f.Clock
}

export function createPayment(
  { pay, confirm }: PaymentDeps,
  { redirect, payFailed, ...options }: Options,
) {
  return f.actor(paymentMachine, {
    ...options,
    onOutput: {
      redirect: ({ url }) => redirect(url),
      payFailed: ({ error }) => payFailed(error),
    },
    work: {
      paying: ({ invoice }, scope) => pay(invoice, scope),
      confirming: ({ invoice }, scope) => confirm(invoice, scope),
    },
  })
}
