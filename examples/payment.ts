import * as v from "valibot"
import * as f from "../src/index.js"
import { emit, match } from "../src/workflow.js"

const charge = f.task<"paid" | "challenged">()
const confirm = f.task<{ type: "paid" } | { type: "redirect"; url: string }>()
const invoice = f.schema(v.object({ invoice: v.string() }))
const fail = f.to("idle", (_, error: unknown) => emit(undefined, { type: "payFailed", error }))

export const paymentMachine = f.machine("idle", {
  idle: { pay: "paying" },
  paying: invoice({
    cancel: "idle",
    pay: charge({ input: "invoice", match: { paid: "idle", challenged: "confirming" }, fail }),
  }),
  confirming: invoice({
    cancel: "idle",
    confirm: confirm({
      input: "invoice",
      by: "type",
      match: {
        paid: "idle",
        redirect: f.to("redirecting", ({ invoice }, result) => emit({ invoice }, result)),
      },
      fail,
    }),
  }),
  redirecting: invoice({ reset: f.after(10_000, "idle") }),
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
