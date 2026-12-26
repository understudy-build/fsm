# Workflows and observers

To wait for a single task, await [`send.<event>().tasks.<name>`](work.md). Import from `@understudy-build/fsm/workflow` when a flow spans multiple states, skips states automatically, or notifies observers outside the caller:

| What you need                                                     | Helper                                                            | XState v5 equivalent  |
| ----------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------- |
| Wait until **this specific click/send** reaches a final state     | [`waitFor(send, states)`](#follow-a-payment-through-confirmation) | _(none built-in)_     |
| Wait until an actor reaches a state (regardless of who sent it)   | [`waitFor(actor, state)`](#observe-a-state-reached-elsewhere)     | `waitFor(actor, ...)` |
| Leave a state immediately on entry when a condition already holds | [`when(predicate, next)`](#skip-a-state-that-has-nothing-to-do)   | `always: [...]`       |
| Emit a typed event from a transition (e.g. a timer expiry)        | [`emit(data, output)`](#report-a-transition-without-a-caller)     | `emit(...)`           |
| Exhaustively handle every member of a tagged union                | [`match(value, { by, match })`](#handle-each-kind-of-output)      | _(TS helper)_         |

## Follow a payment through confirmation

A single user click (`pay`) might finish in `paying` OR pass through a second `confirming` step (such as 3DS verification). Pass the send to `waitFor` along with **every state that can end the flow** — including failure, cancellation, and timeout so the caller never hangs if the flow exits early:

```ts
import * as f from "@understudy-build/fsm"
import { waitFor } from "@understudy-build/fsm/workflow"

const paymentMachine = f.machine("idle", {
  idle: { pay: "paying" },
  paying: f.on(f.data<string>, {
    cancel: "idle",
    deadline: f.after(10_000, "expired"), // ends as soon as paying moves to confirming
    // `match` routes a union return value to different states (like XState guarded onDone).
    charge: f.task(f.data<"paid" | "challenged">, {
      match: {
        paid: "paid",
        // A string label only selects a plain state. Carry the invoice ID explicitly.
        challenged: f.to("confirming", (invoice) => invoice),
      },
      fail: "declined",
    }),
  }),
  // The challenged mapper gives confirming its string data and types the confirm task.
  confirming: {
    cancel: "idle",
    confirm: f.task({ done: "paid", fail: "declined" }),
  },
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
  // Register before the first await. Include idle for cancellation.
  const finished = waitFor(payment, ["paid", "declined", "expired", "idle"])

  // TypeScript infers only charge on payment.tasks. Confirm starts on a later step.
  console.log(await payment.tasks.charge) // { status: "done", value: "challenged" }
  // When status is "done", TypeScript narrows state to "paid" | "declined" | "expired" | "idle".
  console.log(await finished) // { status: "done", state: "paid" }
}
checkout.stop()
```

The resolved object carries `state` and `data`. Every listed state resolves with `status: "done"`, so inspect `result.state` to distinguish success (`"paid"`) from cancellation (`"idle"`).

- Call `waitFor(send, states)` synchronously right after `send`, before awaiting anything else. Passing a clone, a Vue `ref` proxy or a step from a previous turn throws.
- `waitFor` on a send never rejects. A refused, ignored or stale send resolves with that status. A queued send can still reach any of its declared outcomes, including a [typed refusal](work.md#refused-and-stale-sends).
- After an accepted send, TypeScript narrows the possible statuses to `"done"`, `"stopped"` and `"cancelled"`. A later send cancels the wait if it enters a state outside your list that starts a task or has its own `waitFor`.
- On a `run: "observed"` actor, a wait started before any subscriber arrives stays pending until a subscriber starts the work, and resolves as `"cancelled"` if the last subscriber leaves.

## Observe a state reached elsewhere

Pass the actor itself (like XState's `waitFor`) when you did not trigger the send. Resolves immediately if the actor is already in that state; otherwise waits for the next entry:

```ts
import * as f from "@understudy-build/fsm"
import { waitFor } from "@understudy-build/fsm/workflow"

const connection = f.machine("opening", {
  opening: { connect: f.task({ done: "online", fail: "offline" }) },
  online: {},
  offline: {},
})

const app = f.actor(connection, { tasks: { connect: async () => {} } })
try {
  // Without a timeout/signal, pass just the state name: waitFor(app, "online").
  const online = await waitFor(app, { state: "online", signal: AbortSignal.timeout(1_000) })
  console.log(online.state) // online
} finally {
  app.stop()
}
```

- Unlike `waitFor(send, states)`, `waitFor(actor, ...)` **can reject**: with `signal.reason` when aborted, or with `Stopped` if the actor stops or a child closes first.
- Waiting does not count as subscribing, so it will not wake up a paused `run: "observed"` actor.
- To catch the final state of a [child](composition.md#return-a-child-result-to-its-parent), call `waitFor` before sending the event that finishes the child.

## Skip a state that has nothing to do

`when` is the `@understudy-build/fsm` equivalent of XState's `always` (eventless) transition: as soon as the state is entered, if the predicate returns `true`, the machine leaves immediately before any subscribers see the state or any tasks start.

```ts
import * as f from "@understudy-build/fsm"
import { when } from "@understudy-build/fsm/workflow"

const signup = f.machine("form", {
  form: { submit: "terms" },
  terms: f.on(f.data<{ accepted: boolean }>, {
    // Runs immediately on entry: if already accepted, jumps straight to `ready`.
    skip: when(({ accepted }) => accepted, "ready"),
    accept: "ready",
  }),
  ready: {},
})

console.log(signup.next.submit({ accepted: false }).state) // terms
console.log(signup.next.submit({ accepted: true }).state) // ready
```

- A `when` rule has no event payload. Use `when(predicate, f.to("next", data => data))` to carry the current state's data forward.
- Multiple `when` rules run in declaration order and chain across states until none matches. A refusal inside a `when` destination falls through to the next rule.
- An automatic cycle throws `RangeError` before committing (returning to a dataless state, or exceeding 1,000 chained automatic transitions).
- If only one event needs the shortcut, an [ordered branch array](api.md#try-branches-in-order) on that event is simpler.

## Report a transition without a caller

When a click triggers work, react right next to `await send.submit().tasks.save` ([example](frameworks.md#build-a-form-in-react)). Use `emit` (like XState's `emit`) when the **machine itself** originates something the app must hear — such as a timer expiring or a background stream pushing an alert:

```ts
import * as f from "@understudy-build/fsm"
import { virtualClock } from "@understudy-build/fsm/verify"
import { emit } from "@understudy-build/fsm/workflow"

const reservation = f.machine("held", {
  held: {
    expire: f.after(
      60_000,
      // The first argument leaves released empty. The second types the output.
      f.to("released", () => emit(undefined, "holdExpired")),
    ),
  },
  released: {},
})

const clock = virtualClock()
// TypeScript requires onOutput and infers the literal "holdExpired" for output.
const app = f.actor(reservation, {
  clock,
  onOutput: (output) => console.log(output),
})
clock.advance(60_000) // holdExpired
app.stop()
```

`onOutput` runs after subscribers observe the new state. Pure `machine.step` / `machine.next` transitions collect emitted values in `step.outputs` instead.

### Handle each kind of output

`match` is an exhaustive switch for any tagged union (such as outputs in `onOutput` or plain `{ state, data }` snapshots). `by` names the discriminant field; TypeScript errors if any variant is missing:

```ts
import { match } from "@understudy-build/fsm/workflow"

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

See [`examples/payment.ts`](../examples/payment.ts) for using `match` inside `onOutput`. For a live view, use [`view.match`](api.md#narrow-a-live-view); for a task's return value, use [the task's `match`](work.md#choose-where-the-result-goes).
