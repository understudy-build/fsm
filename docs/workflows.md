# Workflows and observers

To wait for a single task, await [`step.tasks.<name>`](work.md). Import from `@understudy-build/fsm/workflow` when a flow spans multiple states, skips states automatically, or notifies observers outside the caller:

| What you need                                                     | Helper                                                            |
| ----------------------------------------------------------------- | ----------------------------------------------------------------- |
| Decide once and route by the result                               | [`match(decide, cases)`](#route-a-decision)                       |
| Follow one send through several states                            | [`waitFor(step, states)`](#follow-a-payment-through-confirmation) |
| Wait until an actor reaches a state (regardless of who sent it)   | [`waitFor(actor, state)`](#observe-a-state-reached-elsewhere)     |
| Leave a state immediately on entry when a condition already holds | [`when(predicate, next)`](#skip-a-state-that-has-nothing-to-do)   |
| Emit a typed event from a transition (e.g. a timer expiry)        | [`emit(data, output)`](#report-a-transition-without-a-caller)     |
| Exhaustively handle every member of a tagged union                | [`match(value, cases)`](#handle-each-kind-of-output)              |

## Route a decision

Use `match` from `@understudy-build/fsm/workflow` when a single check determines several possible
destinations. It calls your decision function once with the current data and event payload. Provide a
route for each `kind` it returns. A mapper receives the current data and the matching result. A state
name alone enters that state without storing the result.

```ts
import * as f from "@understudy-build/fsm"
import { match } from "@understudy-build/fsm/workflow"

type Draft = { title: string; error?: string }
function validate({ title }: Draft) {
  return title.trim()
    ? ({ kind: "valid", value: title.trim() } as const)
    : ({ kind: "invalid", message: "Enter a title." } as const)
}

const form = f.machine(
  { state: "editing", data: { title: "" } },
  {
    editing: f.on(f.data<Draft>, {
      submit: match(validate, {
        valid: f.to("saving", (_, result) => result.value),
        invalid: f.stay((draft, result) => ({ ...draft, error: result.message })),
      }),
    }),
    saving: f.data<string>,
  },
)

const hint = match(validate({ title: "" }), {
  valid: ({ value }) => value,
  invalid: ({ message }) => message,
})
console.log(hint) // Enter a title.

const next = form.next.submit()
if (next.state === "editing") console.log(next.data.error) // Enter a title.
```

See the [complete form](dom.md#focus-a-field-after-validation). For independent checks that should
stop at the first successful route, keep an ordered list with `f.skip`.

## Follow a payment through confirmation

A successful charge can still require confirmation. Awaiting `payment.tasks.charge` only tells you how the first request ended. Register `waitFor` on the original step to follow the payment through confirmation. Include failure, cancellation and timeout states so the wait also ends when payment stops early.

```ts
import * as f from "@understudy-build/fsm"
import { waitFor } from "@understudy-build/fsm/workflow"

const paymentMachine = f.machine("idle", {
  idle: { pay: "paying" },
  paying: f.on(f.data<string>, {
    cancel: "idle",
    deadline: f.after(10_000, "expired"), // ends as soon as paying moves to confirming
    // `match` routes a union return value to different states.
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

- Pass the original step to `waitFor` immediately, before the first `await`. A clone or a step from a previous turn throws synchronously. A Vue `ref` proxy of the step works.
- Once registered, the promise never rejects. A refused, ignored or stale send resolves with that status. A queued send can still reach any of its declared outcomes, including a [typed refusal](work.md#refused-and-stale-sends).
- After an accepted send, TypeScript narrows the possible statuses to `"done"`, `"stopped"` and `"cancelled"`. A later send cancels the wait if it enters a state outside your list that starts a task or has its own `waitFor`.
- On a `run: "observed"` actor, a wait started before any subscriber arrives stays pending until a subscriber starts the work, and resolves as `"cancelled"` if the last subscriber leaves.

## Observe a state reached elsewhere

Pass the actor itself when you did not trigger the send. Resolves immediately if the actor is already in that state; otherwise waits for the next entry:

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

- `waitFor(actor, ...)` rejects with `signal.reason` on abort or with `Stopped` if the actor stops or a child closes first.
- Waiting does not count as subscribing, so it will not wake up a paused `run: "observed"` actor.
- To catch the final state of a [child](composition.md#return-a-child-result-to-its-parent), call `waitFor` before sending the event that finishes the child.

## Skip a state that has nothing to do

On entry, `when` evaluates its predicate. If it returns `true`, the machine leaves before subscribers see the state or any tasks start.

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

When a click triggers work, react right next to `await send.submit().tasks.save` ([example](frameworks.md#build-a-form-in-react)). Use `emit` when the **machine itself** originates something the app must hear — such as a timer expiring or a background stream pushing an alert:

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

Pass a value to `match` to run a handler immediately. TypeScript checks that you cover every case. The short form uses `kind`. For another field, such as `state` on a snapshot, name it with `by`.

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
