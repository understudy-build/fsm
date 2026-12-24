import * as f from "@understudy-build/fsm"
import * as v from "valibot"

const charge = f.data<"paid" | "challenged">
const confirm = f.data<{ type: "paid" } | { type: "redirect"; url: string }>
const invoice = f.schema(v.object({ invoice: v.string() }))
const fail = f.to("payFailed", (_, error: unknown) => ({ error }))
const submit = { pay: "paying" } as const
/** The states that end a payment. */
export const settled = ["paid", "payFailed", "redirecting", "idle"] as const
export const paymentMachine = f.machine("idle", {
  idle: submit,
  paid: f.on(f.discard, submit),
  payFailed: f.on(f.data<{ error: unknown }>, submit),
  paying: f.on(invoice, {
    cancel: "idle",
    pay: f.task(charge, {
      input: "invoice",
      match: { paid: "paid", challenged: f.to("confirming", (data) => data) },
      fail,
    }),
  }),
  confirming: f.on(invoice, {
    cancel: "idle",
    confirm: f.task(confirm, {
      input: "invoice",
      by: "type",
      match: {
        paid: "paid",
        redirect: f.to("redirecting", ({ invoice }, result) => ({ invoice, url: result.url })),
      },
      fail,
    }),
  }),
  redirecting: f.on(f.data<{ invoice: string; url: string }>, { reset: f.after(10_000, "idle") }),
})
