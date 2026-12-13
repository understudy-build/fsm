import * as p from "../src/index.js"

const charge = p.request<"paid" | "challenged">()
const confirm = p.request<p.Cases<{ paid: void; redirect: { url: string } }>>()
const invoice = p.state({ invoice: "string" })
const fail = p.to("idle", (_, error: unknown) => p.emit({}, { _tag: "payFailed", error }))

export const paymentMachine = p.machine("idle", {
  idle: { pay: "paying" },
  paying: invoice({
    cancel: "idle",
    [p.task]: charge({ input: "invoice", match: { paid: "idle", challenged: "confirming" }, fail }),
  }),
  confirming: invoice({
    cancel: "idle",
    [p.task]: confirm({
      input: "invoice",
      match: {
        paid: "idle",
        redirect: p.to("redirecting", ({ invoice }, result) => p.emit({ invoice }, result)),
      },
      fail,
    }),
  }),
  redirecting: invoice({ [p.after]: [10_000, "idle"] }),
})

export type Payment = p.StateOf<typeof paymentMachine>
export const isPaymentBusy = (state: Payment) => state._tag === "paying" || state._tag === "confirming"

type Tasks = p.TasksOf<typeof paymentMachine>
export type PaymentDeps = { pay: Tasks["paying"]; confirm: Tasks["confirming"] }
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
    work: { paying: pay, confirming: confirm },
  })
}
