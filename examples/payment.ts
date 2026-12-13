import {
  actor,
  after,
  emit,
  request,
  machine,
  state,
  task,
  to,
  type Cases,
  type Clock,
  type StateOf,
  type TasksOf,
} from "../src/index.js"

const charge = request<"paid" | "challenged">()
const confirm = request<Cases<{ paid: void; redirect: { url: string } }>>()
const invoice = state({ invoice: "string" })
const fail = to("idle", (_, error: unknown) => emit({}, { _tag: "payFailed", error }))

export const paymentMachine = machine("idle", {
  idle: { pay: "paying" },
  paying: invoice({
    cancel: "idle",
    [task]: charge({ input: "invoice", match: { paid: "idle", challenged: "confirming" }, fail }),
  }),
  confirming: invoice({
    cancel: "idle",
    [task]: confirm({
      input: "invoice",
      match: {
        paid: "idle",
        redirect: to("redirecting", ({ invoice }, result) => emit({ invoice }, result)),
      },
      fail,
    }),
  }),
  redirecting: invoice({ [after]: [10_000, "idle"] }),
})

export type Payment = StateOf<typeof paymentMachine>
export const isPaymentBusy = (state: Payment) => state._tag === "paying" || state._tag === "confirming"

type Tasks = TasksOf<typeof paymentMachine>
export type PaymentDeps = { pay: Tasks["paying"]; confirm: Tasks["confirming"] }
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
    work: { paying: pay, confirming: confirm },
  })
}
