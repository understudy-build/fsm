import { actor, after, emit, machine, task, to, type Cases, type Clock } from "../src/index.js"

type Invoice = { invoice: string }
export type Payment = Cases<{
  idle: void
  paying: Invoice
  confirming: Invoice
  redirecting: Invoice
}>
type Event = Cases<{ pay: Invoice; cancel: void }>
type Charge = "paid" | "challenged"
type Confirmation = Cases<{ paid: void; redirect: { url: string } }>

export const isPaymentBusy = (state: Payment) => state._tag === "paying" || state._tag === "confirming"

const fail = to("idle", (_, error: unknown) => emit({}, { _tag: "payFailed", error }))

export const paymentMachine = machine<{
  state: Payment
  event: Event
  tasks: { paying: Charge; confirming: Confirmation }
}>()({
  initial: "idle",
  states: {
    idle: { pay: to("paying", (_, { invoice }) => ({ invoice })) },
    paying: {
      cancel: "idle",
      [task]: {
        match: { paid: "idle", challenged: to("confirming", ({ invoice }) => ({ invoice })) },
        fail,
      },
    },
    confirming: {
      cancel: "idle",
      [task]: {
        match: {
          paid: "idle",
          redirect: to("redirecting", ({ invoice }, result) => emit({ invoice }, result)),
        },
        fail,
      },
    },
    redirecting: { [after]: [10_000, "idle"] },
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
  clock?: Clock
}

export function createPayment(
  { pay, confirm }: PaymentDeps,
  { redirect, payFailed, ...options }: Options,
) {
  return actor(paymentMachine, {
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
