import { HttpResponse } from "msw/http"
import * as v from "valibot"
import { expect, it } from "vitest"

import { createPayment } from "../../examples/payment.js"
import { decode } from "../../src/persist.js"
import { waitFor } from "../../src/workflow.js"
import { endpoint, network, origin } from "./server.js"

network()

const charge = v.picklist(["paid", "challenged"])
const confirmation = v.variant("type", [
  v.object({ type: v.literal("paid") }),
  v.object({ type: v.literal("redirect"), url: v.string() }),
])

async function post(path: string, body: object, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(origin + path, {
    method: "POST",
    body: JSON.stringify(body),
    signal,
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}
async function parse<A>(schema: Parameters<typeof decode<A>>[0], body: unknown) {
  const decoded = await decode(schema, body)
  if (decoded.status !== "ok") throw new Error("Unexpected reply")
  return decoded.value
}

function checkout() {
  const charges = endpoint("post", `${origin}/charges`)
  const confirmations = endpoint("post", `${origin}/confirmations`)
  const redirects: string[] = []
  const failures: unknown[] = []
  const app = createPayment(
    {
      pay: async (invoice, { signal }) =>
        parse(charge, await post("/charges", { invoice }, signal)),
      confirm: async (invoice, { signal }) =>
        parse(confirmation, await post("/confirmations", { invoice }, signal)),
    },
    { redirect: (url) => redirects.push(url), payFailed: (error) => failures.push(error) },
  )
  return { app, charges, confirmations, failures, redirects }
}

it("follows a challenged charge to the bank with the same invoice", async () => {
  const { app, charges, confirmations, failures, redirects } = checkout()
  app.view.send.pay!({ invoice: "inv-1" })
  const charged = await charges.call(0)
  expect(JSON.parse(charged.text)).toEqual({ invoice: "inv-1" })
  charged.reply(HttpResponse.json("challenged"))
  const confirmed = await confirmations.call(0)
  expect(JSON.parse(confirmed.text)).toEqual({ invoice: "inv-1" })
  confirmed.reply(HttpResponse.json({ type: "redirect", url: "https://bank.test/3ds" }))
  await waitFor(app, "redirecting")
  expect(redirects).toEqual(["https://bank.test/3ds"])
  expect(failures).toEqual([])
  app.stop()
})

it("charges once for a double click on the same view", async () => {
  const { app, charges } = checkout()
  const pay = app.view.send.pay!
  expect(pay({ invoice: "inv-1" }).status).toBe("accepted")
  expect(pay({ invoice: "inv-1" }).status).toBe("stale")
  const call = await charges.call(0)
  call.reply(HttpResponse.json("paid"))
  await waitFor(app, "idle")
  expect(charges.calls).toHaveLength(1)
  app.stop()
})

it("abandons the request on cancel, and a late reply cannot open the bank page", async () => {
  const { app, charges, confirmations, failures, redirects } = checkout()
  app.view.send.pay!({ invoice: "inv-1" })
  const call = await charges.call(0)
  app.attempt("cancel")
  await expect.poll(() => call.signal.aborted).toBe(true)
  call.reply(HttpResponse.json("challenged"))
  app.view.send.pay!({ invoice: "inv-2" })
  const next = await charges.call(1)
  next.reply(HttpResponse.json("paid"))
  await waitFor(app, "idle")
  expect(confirmations.calls).toEqual([])
  expect(redirects).toEqual([])
  expect(failures).toEqual([])
  app.stop()
})

it.each([
  ["a declined card", () => new HttpResponse(null, { status: 402 }), "HTTP 402"],
  ["a reply that breaks the contract", () => HttpResponse.json("refunded"), "Unexpected reply"],
])("reports %s and accepts another payment", async (_, response, message) => {
  const { app, charges, failures } = checkout()
  app.view.send.pay!({ invoice: "inv-1" })
  const call = await charges.call(0)
  call.reply(response())
  await waitFor(app, "idle")
  expect(failures).toEqual([new Error(message)])
  expect(app.can("pay", { invoice: "inv-1" })).toBe(true)
  app.stop()
})
