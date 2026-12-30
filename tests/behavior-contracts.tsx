/** @jsxImportSource @understudy-build/fsm/dom */
import { check, sample } from "@understudy-build/fsm/check"
import { actor } from "@understudy-build/fsm/dom"
import { inspect } from "@understudy-build/fsm/dom/inspect"

import { checkout } from "../examples/quote.js"

export function checks() {
  const options = { actions: [sample("Pay")], render: () => <section /> }
  // @ts-expect-error quote can be settled only with a number
  check(checkout, { ...options, tasks: { quote: [{ value: "free" }] } })
  // @ts-expect-error every task needs at least one sampled reply
  check(checkout, { ...options, tasks: { quote: [] } })
  // @ts-expect-error a click and a text input cannot be the same sample
  sample("Pay", { role: "button", value: "7" })

  check(checkout, {
    actions: [sample("Pay")],
    tasks: { quote: [{ value: 7 }] },
    render(session) {
      const view = actor(session)
      // @ts-expect-error checkout takes no payment amount
      return <button onClick={() => view.send.checkout?.(7)}>Pay</button>
    },
    invariants: {
      "Has the quoted amount": ({ action, snapshot }) => {
        if (action?.kind !== "settle" || "error" in action) return true
        const amount: number = action.value
        // @ts-expect-error waiting has no price
        void snapshot.data.price
        return snapshot.state === "priced" && snapshot.data.price === amount
      },
    },
  })
}

export function reportedVisit(node: Node): number | undefined {
  return inspect(node)?.bindings[0]?.resources[0]?.snapshot?.visit
}
