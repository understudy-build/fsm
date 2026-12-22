# Workflows and observers

To wait for one task, await [its promise on the send](work.md). Use these patterns when the work spans several states or starts outside the caller.

| What should trigger the caller?                                   | Pattern                                                                               |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| This payment reaches a final state                                | [Declare `f.request` on the initiating event](#follow-a-payment-through-confirmation) |
| The actor reaches a state, regardless of which event got it there | [Observe with `waitFor`](#observe-a-state-reached-elsewhere)                          |
| Every expiry should notify the app, even without a waiting caller | [Emit an output](#report-a-transition-without-a-caller)                               |

## Follow a payment through confirmation

A charge can succeed at once or need a second task. `until` lists the states that finish the payment. Include failure, cancellation and timeout, or a caller can wait forever after the machine leaves the flow.

```ts
import * as f from "@local/fsm"

const invoice = f.state<string>()
const paymentMachine = f.machine("idle", {
  idle: {
    pay: f.request("paying", { until: ["paid", "declined", "expired", "idle"] }),
  },
  paying: invoice({
    cancel: "idle",
    deadline: f.after(10_000, "expired"),
    charge: f.task<"paid" | "challenged">()({
      match: {
        paid: "paid",
        challenged: f.to("confirming", (invoice) => invoice),
      },
      fail: "declined",
    }),
  }),
  confirming: invoice({
    cancel: "idle",
    confirm: f.task({ done: "paid", fail: "declined" }),
  }),
  paid: {},
  declined: {},
  expired: {},
})

const checkout = f.actor(paymentMachine, {
  tasks: {
    charge: async (id) => (id === "inv-42" ? "challenged" : "paid"),
    confirm: async (id) => {
      console.log("Confirming", id)
    },
  },
})

try {
  const payment = checkout.view.send.pay!("inv-42")
  console.log(await payment.tasks.charge) // { status: "done", value: "challenged" }
  console.log(await payment.finished) // { status: "done", state: "paid" }
} finally {
  checkout.stop()
}
```

`finished` carries the state reached and its `data`. Its `status` is `done` for every state in `until`, so check `state` to tell a payment from a cancellation: here `cancel()` resolves it with `{ status: "done", state: "idle" }`.

- `tasks` covers the first destination only: `payment.tasks.confirm` does not exist.
- The deadline belongs to `paying`, so it ends when confirmation starts.
- `finished` never rejects. It resolves as `refused`, `stale` or `stopped` [like a task promise](work.md#handle-interruptions). It resolves as `cancelled` when a later send enters a state outside `until`, if that send uses `f.request` or the state it enters has a task.
- With `run: "observed"`, a request sent before anyone subscribes stays open until a subscriber lets its work run, and resolves as `cancelled` when the last one leaves.

## Observe a state reached elsewhere

Use `waitFor` when you have an actor and no initiating send. It resolves at once if the actor is already in the target state. Otherwise it matches any later visit, including one started by someone else's request.

```ts
import * as f from "@local/fsm"
import { waitFor } from "@local/fsm/wait"

const connection = f.machine("opening", {
  opening: { connect: f.task({ done: "online", fail: "offline" }) },
  online: {},
  offline: {},
})

const app = f.actor(connection, { tasks: { connect: async () => {} } })
try {
  const online = await waitFor(app, { state: "online", signal: AbortSignal.timeout(1_000) })
  console.log(online.state) // online
} finally {
  app.stop()
}
```

Without a timeout, pass just the name: `waitFor(app, "online")`.

- Unlike a task promise, a wait can reject: with `signal.reason` when aborted, or with `Stopped` from `@local/fsm/wait` when the actor stops or the child closes.
- A wait does not count as a subscriber, so it never starts work on a `run: "observed"` actor.
- To catch the last state of a [child](composition.md#return-a-child-result-to-its-parent), register the wait before the child closes.

## Report a transition without a caller

Keep a one-off reaction such as closing a form after saving [beside the send](../README.md#in-react). Use `emit` from `@local/fsm/output` when the actor itself must report an event, such as a reservation expiring on a timer.

```ts
import * as f from "@local/fsm"
import { emit } from "@local/fsm/output"
import { virtualClock } from "@local/fsm/verify"

const reservation = f.machine("held", {
  held: {
    expire: f.after(
      60_000,
      f.to("released", () => emit(undefined, "holdExpired")),
    ),
  },
  released: {},
})

const clock = virtualClock()
const app = f.actor(reservation, {
  clock,
  onOutput: (output) => console.log(output),
})
clock.advance(60_000) // holdExpired
app.stop()
```

The first argument to `emit` is the destination's data, `undefined` here because `released` has none. The rest are the outputs, which can be any value. TypeScript requires `onOutput` on an actor whose machine emits. It runs after subscribers see the new state. Pure steps collect outputs in `step.outputs` instead.
