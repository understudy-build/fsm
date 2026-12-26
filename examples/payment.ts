import * as f from "@understudy-build/fsm"
import { emit, match } from "@understudy-build/fsm/workflow"
import * as v from "valibot"

const charge = f.data<"paid" | "challenged">
const confirm = f.data<{ type: "paid" } | { type: "redirect"; url: string }>
const invoice = f.schema(v.object({ invoice: v.string() }))
const fail = f.to("idle", (_, error: unknown) => emit(undefined, { type: "payFailed", error }))

export const paymentMachine = f.machine("idle", {
  idle: f.on(f.discard, { pay: "paying" }),
  paying: f.on(invoice, {
    cancel: "idle",
    pay: f.task(charge, {
      input: "invoice",
      match: { paid: "idle", challenged: f.to("confirming", (data) => data) },
      fail,
    }),
  }),
  confirming: f.on(invoice, {
    cancel: "idle",
    confirm: f.task(confirm, {
      input: "invoice",
      by: "type",
      match: {
        paid: "idle",
        redirect: f.to("redirecting", ({ invoice }, result) => emit({ invoice }, result)),
      },
      fail,
    }),
  }),
  redirecting: f.on(invoice, { reset: f.after(10_000, "idle") }),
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
