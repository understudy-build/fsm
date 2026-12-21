# Workflows and observers

Use [`await send.search(...)`](work.md) for a task result. Choose a different completion condition when the work spans several states or starts outside the caller.

| What should trigger the caller?                                   | Pattern                                                                               |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| This payment reaches a final state                                | [Declare `f.request` on the initiating event](#follow-a-payment-through-confirmation) |
| The actor reaches a state, regardless of which event got it there | [Observe with `waitFor`](#observe-a-state-reached-elsewhere)                          |
| Every expiry should notify the app, even without a waiting caller | [Emit an output](#report-a-transition-without-a-caller)                               |

## Follow a payment through confirmation

A charge can succeed immediately or require a second task. Declare the states that finish the payment, including failure, cancellation and timeout. Otherwise a caller can wait indefinitely after the machine leaves the payment flow.

```ts
import * as f from "@local/fsm"

const invoice = f.state<{ invoice: string }>()
const paymentMachine = f.machine("idle", {
  idle: {
    pay: f.request("paying", { until: ["paid", "declined", "expired", "idle"] }),
  },
  paying: invoice({
    cancel: "idle",
    deadline: f.after(10_000, "expired"),
    charge: f.task<"paid" | "challenged">()({
      input: "invoice",
      match: {
        paid: "paid",
        challenged: f.to("confirming", ({ invoice }) => ({ invoice })),
      },
      fail: "declined",
    }),
  }),
  confirming: invoice({
    cancel: "idle",
    confirm: f.task({ input: "invoice", done: "paid", fail: "declined" }),
  }),
  paid: {},
  declined: {},
  expired: {},
})

const checkout = f
  .actor(paymentMachine, {
    tasks: {
      charge: async (id) => (id === "inv-42" ? "challenged" : "paid"),
      confirm: async (id) => {
        console.log("Confirming", id)
      },
    },
  })
  .start()

try {
  const send = checkout.at("idle")!
  const payment = send.pay({ invoice: "inv-42" })
  console.log(await payment.charge) // { _tag: "done", value: "challenged" }
  console.log(await payment) // { _tag: "paid" }
} finally {
  checkout.stop()
}
```

- If you only need the final state, use `const state = await send.pay({ invoice })`. Named promises cover the direct destination, so `payment.charge` exists and `payment.confirm` does not.
- If `until` includes the first destination, the workflow resolves on entry. You can still await the named task for its service result.
- `match` covers every string or tagged result. Use `f.to` to carry required fields into a new state. The deadline belongs to `paying` and ends when confirmation starts.
- Here `cancel()` reaches `idle`, so the payment resolves with `{ _tag: "idle" }`. A replacement awaitable send that enters a new visit cancels the previous request. A stale action, refusal or actor stop can also [interrupt the request](work.md#handle-interruptions).

A workflow returns the final state through a promise. JavaScript calls a function named `then` on any object passed to a promise resolver. If a completion state contains such a function, the actor rejects the transition before commit. A direct send throws `TypeError`. A later service reply reports the error through `onError` and resolves the affected workflow as `cancelled`. A non-callable field named `then` is safe.

If synchronous feedback exceeds `maxSteps`, the actor throws `FeedbackLoop` and cancels open workflows. Promises for tasks that could not start or whose replies were discarded resolve as `cancelled`.

When the last subscriber leaves an actor without a `start()` pin, the workflow resolves as `cancelled`. A task with `onUnsubscribe: "finish"` still delivers its result through the named promise. See [actor ownership](frameworks.md#choose-who-owns-the-work).

## Observe a state reached elsewhere

Use `waitFor` from `@local/fsm/wait` when you have an actor and no initiating send. The wait resolves immediately if the actor is already in the target state. Otherwise it can match **any** later visit, including a replacement request.

```ts
import * as f from "@local/fsm"
import { waitFor } from "@local/fsm/wait"

const connection = f.machine("opening", {
  opening: { connect: f.task({ done: "online", fail: "offline" }) },
  online: {},
  offline: {},
})

const app = f.actor(connection, { tasks: { connect: async () => {} } }).start()
try {
  const online = await waitFor(app, { tag: "online", signal: AbortSignal.timeout(1_000) })
  console.log(online._tag) // online
} finally {
  app.stop()
}
```

A wait neither starts work nor keeps the actor running. Register it before a [child closes](composition.md#return-a-child-result-to-its-parent) to catch a transient commit. Pass just the tag, such as `waitFor(app, "online")`, when no timeout is needed.

An aborted wait rejects with `signal.reason` and leaves the actor running. Stopping the actor or closing the child rejects pending waits with `Stopped` from `@local/fsm/wait`.

## Report a transition without a caller

Keep a one-off reaction such as opening an uploaded file [beside the send](../README.md#connect-a-ui). Use `emit` from `@local/fsm/output` when the actor itself must report an event, such as a reservation expiring on a timer.

```ts
import * as f from "@local/fsm"
import { emit } from "@local/fsm/output"
import { virtualClock } from "@local/fsm/verify"

const reservation = f.machine("held", {
  held: {
    expire: f.after(
      60_000,
      f.to("released", () => emit({}, { _tag: "holdExpired" })),
    ),
  },
  released: {},
})

const clock = virtualClock()
const app = f
  .actor(reservation, {
    clock,
    onOutput: (event) => console.log(event._tag),
  })
  .start()
clock.advance(60_000) // holdExpired
app.stop()
```

The first argument to `emit` supplies the destination fields. The second is the notification. Actors with outputs require `onOutput` and deliver it after subscribers see the new state. Pure steps collect outputs in `step.outputs` for replay.
