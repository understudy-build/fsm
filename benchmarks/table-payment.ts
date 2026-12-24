import * as f from "../src/index.js"
import { emit, match } from "../src/workflow.js"

type Invoice = { invoice: string }
type States = {
  idle: void
  paying: Invoice
  confirming: Invoice
  redirecting: Invoice
}
type Event = { pay: Invoice; cancel: void }
type Charge = "paid" | "challenged"
type Confirmation = { type: "paid" } | { type: "redirect"; url: string }

const fail = f.to("idle", (_, error: unknown) => emit(undefined, { type: "payFailed", error }))

export const paymentMachine = f.machine<{ state: States; event: Event }>()({
  initial: "idle",
  states: {
    idle: f.on(f.discard, { pay: f.to("paying", (_, { invoice }: Invoice) => ({ invoice })) }),
    paying: {
      cancel: "idle",
      pay: f.task(f.data<Charge>, {
        match: { paid: "idle", challenged: f.to("confirming", ({ invoice }) => ({ invoice })) },
        input: "invoice",
        fail,
      }),
    },
    confirming: {
      cancel: "idle",
      confirm: f.task(f.data<Confirmation>, {
        by: "type",
        match: {
          paid: "idle",
          redirect: f.to("redirecting", ({ invoice }, result) => emit({ invoice }, result)),
        },
        input: "invoice",
        fail,
      }),
    },
    redirecting: { reset: f.after(10_000, "idle") },
  },
})

export type Payment = f.StateOf<typeof paymentMachine>
export const isPaymentBusy = ({ state }: Payment) => state === "paying" || state === "confirming"

export type PaymentDeps = f.TasksOf<typeof paymentMachine>
type Options = {
  redirect: (url: string) => void
  payFailed: (error: unknown) => void
  clock?: f.Clock
}

export function createPayment(tasks: PaymentDeps, { redirect, payFailed, ...options }: Options) {
  return f.actor(paymentMachine, {
    ...options,
    onOutput: (item) =>
      match(item, {
        by: "type",
        match: {
          redirect: ({ url }) => redirect(url),
          payFailed: ({ error }) => payFailed(error),
        },
      }),
    tasks,
  })
}
