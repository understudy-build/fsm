# Workflows and observers

To wait for one task, await [its promise on the send](work.md). Use `@local/fsm/workflow` when the work spans several states or starts outside the caller.

| What you need                                                     | Pattern                                                              |
| ----------------------------------------------------------------- | -------------------------------------------------------------------- |
| Know when this payment reaches a final state                      | [Pass its send to `waitFor`](#follow-a-payment-through-confirmation) |
| Know when the actor reaches a state, whichever event got it there | [Pass the actor to `waitFor`](#observe-a-state-reached-elsewhere)    |
| Leave a state at once when its data already allows it             | [Declare a `when` rule](#skip-a-state-that-has-nothing-to-do)        |
| Notify the app of every expiry, even without a waiting caller     | [Emit an output](#report-a-transition-without-a-caller)              |

## Follow a payment through confirmation

A charge can succeed at once or need a second task. Pass the send to `waitFor` with every state that finishes the payment. Include failure, cancellation and timeout, or a caller can wait forever after the machine leaves the flow.

```ts
import * as f from "@local/fsm"
import { waitFor } from "@local/fsm/workflow"

const invoice = f.state<string>()
const paymentMachine = f.machine("idle", {
  idle: { pay: "paying" },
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

const { view } = checkout
if (view.state === "idle") {
  const payment = view.send.pay("inv-42")
  const finished = waitFor(payment, ["paid", "declined", "expired", "idle"])
  console.log(await payment.tasks.charge) // { status: "done", value: "challenged" }
  console.log(await finished) // { status: "done", state: "paid" }
}
checkout.stop()
```

The result carries the state reached and its `data`. Its `status` is `done` for every state in the list, so check `state` to tell a payment from a cancellation: here `cancel()` resolves it with `{ status: "done", state: "idle" }`.

- Call `waitFor` right after the send, before you await anything else. Later, the actor no longer records what followed that send, so `waitFor` throws. It also throws on a copy of the step, or on the proxy that a Vue `ref` returns.
- The promise never rejects. It resolves as `refused`, `stale` or `stopped` [like a task promise](work.md#handle-interruptions).
- It resolves as `cancelled` when a later send takes over: that send enters a state outside the list, and the state has a task or the caller waits on that send too.
- `payment.tasks` covers the first destination only: `payment.tasks.confirm` does not exist.
- The deadline belongs to `paying`, so it ends when confirmation starts.
- With `run: "observed"`, a wait that starts before anyone subscribes stays open until a subscriber lets the work run, and resolves as `cancelled` when the last one leaves.

## Observe a state reached elsewhere

Pass the actor when you have no send to follow. The promise resolves to the state, at once if the actor is already there. Otherwise it matches the next time the actor enters it, whoever sent the event.

```ts
import * as f from "@local/fsm"
import { waitFor } from "@local/fsm/workflow"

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

- Unlike a wait on a send, this one can reject: with `signal.reason` when aborted, or with `Stopped` when the actor stops or the child closes.
- A wait does not count as a subscriber, so it never starts work on a `run: "observed"` actor.
- To catch the last state of a [child](composition.md#return-a-child-result-to-its-parent), register the wait before the child closes.

## Skip a state that has nothing to do

A `when` rule leaves a state as soon as its test passes, whichever event entered it. Here a user who accepted the terms earlier never sees them again.

```ts
import * as f from "@local/fsm"
import { when } from "@local/fsm/workflow"

const signup = f.machine("form", {
  form: { submit: "terms" },
  terms: f.state<{ accepted: boolean }>()({
    skip: when(({ accepted }) => accepted, "ready"),
    accept: "ready",
  }),
  ready: {},
})

console.log(signup.next.submit({ accepted: false }).state) // terms
console.log(signup.next.submit({ accepted: true }).state) // ready
```

- Subscribers never see the skipped state, and its tasks never start.
- Rules run in declaration order, again in each state they reach, until none matches. A refusal moves on to the next rule.
- A cycle throws `RangeError` before the transition commits: on return to a state without data, or after 1,000 automatic transitions.
- When only one event needs the choice, [a list of branches](api.md#try-branches-in-order) on that event is simpler.

## Report a transition without a caller

Keep a one-off reaction such as closing a form after saving [beside the send](../README.md#build-a-form-in-react). Use `emit` when the actor itself must report an event, such as a reservation expiring on a timer.

```ts
import * as f from "@local/fsm"
import { emit } from "@local/fsm/workflow"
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

### Handle each kind of output

`match` calls one handler per member of a tagged union and does not compile when one is missing. `by` names the field that tells the members apart.

```ts
import { match } from "@local/fsm/workflow"

type Payment = { type: "paid"; receipt: string } | { type: "redirect"; url: string }

function describe(payment: Payment) {
  return match(payment, {
    by: "type",
    match: {
      paid: ({ receipt }) => `Receipt ${receipt}`,
      redirect: ({ url }) => `Continue at ${url}`,
    },
  })
}
console.log(describe({ type: "paid", receipt: "R-7" })) // Receipt R-7
```

[`examples/payment.ts`](../examples/payment.ts) passes its outputs through `match` in `onOutput`. It takes any union, including a machine's own states with `by: "state"`. For a view, use [`view.match`](api.md#narrow-a-live-view), and for a task result [the task's `match`](work.md#choose-where-the-result-goes).
