import { accepted, at } from "./record.js"
import {} from "../src/index.js"
import { waitFor } from "../src/workflow.js"
import { expect, expectTypeOf, it } from "vitest"
import { createPayment, paymentMachine, isPaymentBusy, type PaymentDeps } from "../examples/payment.js"
import { virtualClock } from "../src/verify.js"
import type { EventOf } from "../src/index.js"

const url = "https://bank.example/verify"

function checkout(overrides: Partial<PaymentDeps> = {}) {
  const clock = virtualClock()
  const redirects: string[] = []
  const failures: unknown[] = []
  const payment = createPayment(
    {
      pay: async () => "challenged",
      confirm: async () => ({ type: "redirect", url }),
      ...overrides,
    },
    { clock, redirect: (value) => redirects.push(value), payFailed: (error) => failures.push(error) },
  )
  payment.subscribe(() => {})
  payment.view.send.pay!({ invoice: "inv-42" })
  return { payment, clock, redirects, failures }
}

it("keeps the invoice through the challenge, redirects once and resets at ten seconds", async () => {
  const { payment, clock, redirects, failures } = checkout()
  expectTypeOf<EventOf<typeof payment>["type"]>().toEqualTypeOf<"pay" | "cancel">()
  expect(isPaymentBusy(payment.get())).toBe(true)
  expect(payment.can("cancel")).toBe(true)
  expect(payment.can("pay", { invoice: "inv-42" })).toBe(false)
  expect(await waitFor(payment, "redirecting")).toEqual({
    state: "redirecting",
    data: { invoice: "inv-42" },
  })
  expect(isPaymentBusy(payment.get())).toBe(false)
  expect(payment.attempt("cancel")).toEqual({ status: "ignored" })
  clock.advance(9999)
  expect(payment.get().state).toBe("redirecting")
  clock.advance(1)
  expect(payment.get()).toEqual({ state: "idle" })
  expect(redirects).toEqual([url])
  expect(failures).toEqual([])
  payment.stop()
})

it.each(["paid", "challenged"] as const)(
  "returns to idle without a redirect after %s",
  async (result) => {
    const { payment, redirects, failures } = checkout({
      pay: async () => result,
      confirm: async () => ({ type: "paid" }),
    })
    await waitFor(payment, "idle")
    expect(redirects).toEqual([])
    expect(failures).toEqual([])
    payment.stop()
  },
)

for (const phase of ["pay", "confirm"] as const) {
  it(`delivers the original ${phase} error once`, async () => {
    const error = new Error("declined")
    const { payment, redirects, failures } = checkout({
      [phase]: async () => {
        throw error
      },
    })
    await waitFor(payment, "idle")
    expect(failures).toHaveLength(1)
    expect(failures[0]).toBe(error)
    expect(redirects).toEqual([])
    payment.stop()
  })

  it(`aborts ${phase} and drops its late reply when the same invoice is submitted again`, async () => {
    const requests: AbortSignal[] = []
    const first = Promise.withResolvers<never>()
    const { payment, redirects, failures } = checkout({
      [phase]: (_: string, { signal }: { signal: AbortSignal }) => {
        requests.push(signal)
        if (requests.length === 1) return first.promise
        if (phase === "pay") return Promise.resolve("challenged")
        return Promise.resolve({ type: "redirect", url })
      },
    })
    await waitFor(payment, phase === "pay" ? "paying" : "confirming")
    payment.attempt("cancel")
    expect(requests[0]?.aborted).toBe(true)
    payment.attempt("pay", { invoice: "inv-42" })
    first.reject(new Error("late"))
    await waitFor(payment, "redirecting")
    expect(redirects).toEqual([url])
    expect(failures).toEqual([])
    payment.stop()
  })
}

it("replays an exact bank result with only that branch's destination and outputs", () => {
  const started = accepted(paymentMachine.next.pay({ invoice: "inv-42" }))
  const challenge = accepted(
    paymentMachine.step(at(started), {
      type: "pay.done",
      data: "challenged",
    }),
  )
  expectTypeOf(challenge.state).toEqualTypeOf<"confirming">()
  const redirect = accepted(
    paymentMachine.step(at(challenge), {
      type: "confirm.done",
      data: { type: "redirect", url },
    }),
  )
  expectTypeOf(redirect.state).toEqualTypeOf<"redirecting">()
  const bank = accepted(started.next["pay.done"]("challenged"))
  const redirected = accepted(bank.next["confirm.done"]({ type: "redirect", url }))
  expectTypeOf(redirected.state).toEqualTypeOf<"redirecting">()
  expect(at(redirected)).toEqual(at(redirect))
  expect(at(redirected.next["reset.after"]())).toEqual({ state: "idle" })
  expect(redirect.outputs).toEqual([{ type: "redirect", url }])
  expect(at(paymentMachine.step(at(redirect), "reset.after"))).toEqual({ state: "idle" })
  const paid = paymentMachine.step(at(started), { type: "pay.done", data: "paid" })
  expectTypeOf(paid.outputs).toEqualTypeOf<readonly never[]>()
  expect(at(paid)).toEqual({ state: "idle" })
})
