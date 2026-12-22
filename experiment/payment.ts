import * as v from "valibot"
import * as f from "@local/fsm"

const charge = f.task<"paid" | "challenged">()
const confirm = f.task<{ type: "paid" } | { type: "redirect"; url: string }>()
const invoice = f.schema(v.object({ invoice: v.string() }))
const fail = f.to("payFailed", (_, error: unknown) => ({ error }))
const submit = { pay: "paying" } as const
/** The states that end a payment. */
export const settled = ["paid", "payFailed", "redirecting", "idle"] as const
export const paymentMachine = f.machine("idle", {
  idle: submit,
  paid: submit,
  payFailed: f.state<{ error: unknown }>()(submit),
  paying: invoice({
    cancel: "idle",
    pay: charge({ input: "invoice", match: { paid: "paid", challenged: "confirming" }, fail }),
  }),
  confirming: invoice({
    cancel: "idle",
    confirm: confirm({
      input: "invoice",
      by: "type",
      match: {
        paid: "paid",
        redirect: f.to("redirecting", ({ invoice }, result) => ({ invoice, url: result.url })),
      },
      fail,
    }),
  }),
  redirecting: f.state<{ invoice: string; url: string }>()({ reset: f.after(10_000, "idle") }),
})
