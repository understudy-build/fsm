import * as f from "../src/index.js"

const charge = f.request<"paid" | "challenged">()
const confirm = f.request<f.Cases<{ paid: void; redirect: { url: string } }>>()
const invoice = f.state({ invoice: "string" })
const fail = f.to("idle", (_, error: unknown) => f.emit({}, { _tag: "payFailed", error }))

export const paymentMachine = f.machine("idle", {
  idle: { pay: "paying" },
  paying: invoice({
    cancel: "idle",
    [f.task]: charge({ input: "invoice", match: { paid: "idle", challenged: "confirming" }, fail }),
  }),
  confirming: invoice({
    cancel: "idle",
    [f.task]: confirm({
      input: "invoice",
      match: {
        paid: "idle",
        redirect: f.to("redirecting", ({ invoice }, result) => f.emit({ invoice }, result)),
      },
      fail,
    }),
  }),
  redirecting: invoice({ [f.after]: [10_000, "idle"] }),
})

export type Payment = f.StateOf<typeof paymentMachine>
export const isPaymentBusy = (state: Payment) => state._tag === "paying" || state._tag === "confirming"

type Tasks = f.TasksOf<typeof paymentMachine>
export type PaymentDeps = { pay: Tasks["paying"]; confirm: Tasks["confirming"] }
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
    work: { paying: pay, confirming: confirm },
  })
}
