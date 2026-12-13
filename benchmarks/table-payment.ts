import * as p from "../src/index.js"

type Invoice = { invoice: string }
export type Payment = p.Cases<{
  idle: void
  paying: Invoice
  confirming: Invoice
  redirecting: Invoice
}>
type Event = p.Cases<{ pay: Invoice; cancel: void }>
type Charge = "paid" | "challenged"
type Confirmation = p.Cases<{ paid: void; redirect: { url: string } }>

export const isPaymentBusy = (state: Payment) => state._tag === "paying" || state._tag === "confirming"

const fail = p.to("idle", (_, error: unknown) => p.emit({}, { _tag: "payFailed", error }))

export const paymentMachine = p.machine<{
  state: Payment
  event: Event
  tasks: { paying: Charge; confirming: Confirmation }
}>()({
  initial: "idle",
  states: {
    idle: { pay: p.to("paying", (_, { invoice }) => ({ invoice })) },
    paying: {
      cancel: "idle",
      [p.task]: {
        match: { paid: "idle", challenged: p.to("confirming", ({ invoice }) => ({ invoice })) },
        fail,
      },
    },
    confirming: {
      cancel: "idle",
      [p.task]: {
        match: {
          paid: "idle",
          redirect: p.to("redirecting", ({ invoice }, result) => p.emit({ invoice }, result)),
        },
        fail,
      },
    },
    redirecting: { [p.after]: [10_000, "idle"] },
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
  clock?: p.Clock
}

export function createPayment(
  { pay, confirm }: PaymentDeps,
  { redirect, payFailed, ...options }: Options,
) {
  return p.actor(paymentMachine, {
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
