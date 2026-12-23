# Ask a machine or an actor

`@local/fsm/inspect` says in words what a machine does and why an actor is where it is. There is nothing to subscribe to and nothing to add before a bug: development builds remember recent events on their own.

| Question                                                | Call                                                               |
| ------------------------------------------------------- | ------------------------------------------------------------------ |
| What does this machine do in each state?                | [`explain(machine)`](#read-a-machine)                              |
| Why is the screen in this state? What does it wait for? | [`explain(app)`](#read-the-state-of-an-actor)                      |
| Why did this click do nothing?                          | [`explain(view.send.save())`](#follow-one-send)                    |
| What would this event do now, and why not?              | [`explain(app, "save", data)`](#ask-before-you-send)               |
| Which actors exist, and which line created them?        | `explain()`                                                        |
| How do I get a bug from a user's browser into a test?   | [`record`, then `check.reproduce`](#turn-a-bug-report-into-a-test) |

[`@local/fsm/visual`](visual.md) shows the same answers next to a diagram of the machine. There you can step through the past, and try events on a copy.

`explain` returns text, so it reads the same in a console, a failed test and a chat. It takes whatever you hold: a machine, an actor, a child, the view that `useMachine` returns, its `send`, the result of a send, or a [simulation](testing.md).

## Read a machine

`explain(machine)` lists the events that each state takes, where they lead, and the work that starts, stops or starts over. It runs nothing and works in production builds too. Name an event or a task to see only its rows.

```ts
import * as f from "@local/fsm"
import { explain } from "@local/fsm/inspect"

const booking = f.machine("browsing", {
  browsing: { pick: "holding" },
  holding: f.state<{ seat: string; guests: number }>()({
    pick: f.to("holding"),
    invite: f.stay(({ seat, guests }) => ({ seat, guests: guests + 1 })),
    hold: f.task({ input: "seat", done: "held", fail: "browsing" }),
    expiry: f.after(60_000, "browsing"),
  }),
  held: { release: "browsing" },
})
console.log(explain(booking))
```

```text
Starts in browsing.

browsing
  pick  → holding, stores the data of the event, starts expiry, hold

holding
  pick     enters holding again, stores the data of the event, restarts expiry, hold
  invite   stays in holding, changes its data
  expiry   timer, fires 1 min after entry
    after  → browsing
  hold     task, starts on entry with "seat", and starts over when "seat" changes
    done   → held
    fail   → browsing

held
  release  → browsing

A state takes no event that it does not list.
Leaving a state, or entering it again, stops its work. Late replies and clicks from before do nothing.
```

`invite` leaves `hold` running, because `seat` stays the same. `pick` starts both `hold` and `expiry` over, even for the same seat.

## Read the state of an actor

```ts
import * as f from "@local/fsm"
import { explain } from "@local/fsm/inspect"

const checkout = f.machine(
  { state: "cart", data: { retries: 0 } },
  {
    cart: f.state<{ retries: number }>()({ pay: f.to("paying", (data) => data) }),
    paying: f.state<{ retries: number }>()({
      charge: f.task({
        done: "paid",
        fail: f.to("paying", ({ retries }) => ({ retries: retries + 1 })),
      }),
      timeout: f.after(8000, { when: ({ retries }) => retries === 0, next: "expired" }),
    }),
    paid: {},
    expired: {},
  },
)

let calls = 0
const app = f.actor(checkout, {
  tasks: {
    charge: () => (calls++ ? new Promise<void>(() => {}) : Promise.reject(new Error("503"))),
  },
  onError() {},
})
if (app.view.state === "cart") await app.view.send.pay().tasks.charge
console.log(explain(app))
```

```text
paying { retries: 1 } for 3 ms
Created at /app/checkout.ts:21:15

History
  5 ms ago  ·                       starts in cart { retries: 0 }
  4 ms ago  pay                     cart → paying { retries: 0 }, starts timeout, charge
  3 ms ago  charge.fail Error: 503  enters paying again { retries: 1 }, stops timeout, starts charge

Waiting for
  charge  task running for 3 ms: done → paid, fail → paying

Not running
  timeout  timer: its when is false: ({ retries }) => retries === 0

Takes
  nothing  no event leaves paying
```

The bug is in **Not running**: the retry turned the timeout off. A log of events cannot show that, because a timer that never starts sends none.

- `Waiting for` lists running tasks, streams and children, and the time left on each timer.
- `Not running` lists work that this state declares and that does not run, with the reason.
- An actor lists its children and regions. Pass a child to read only its own events: `explain(app.children.upload)`.
- `explain` calls guards and mappers to answer, which must be pure anyway. It never changes the actor.

## Follow one send

Wrap the call that does nothing. The answer says whether the state ignored it, which branch refused it, or which event had ended the view it came from.

```ts
import * as f from "@local/fsm"
import { explain } from "@local/fsm/inspect"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<string>()({ search: f.to("loading"), cancel: "idle" }),
})
const app = f.actor(search)
app.attempt("search", "Paris")
const paris = app.view
app.attempt("search", "Lyon")
if (paris.state === "loading") console.log(explain(paris.send.cancel()))
// cancel, just now
// Dropped: it was sent from an earlier loading, which "search" had ended just before.
// The actor was in loading "Lyon" when it arrived.
// Read the view again before you send: loading takes search, cancel.
//
// Now loading "Lyon" for 0 ms
```

An accepted send also lists what happened since. Pass the result of a method of `view.send`: a copy of a step and the result of `attempt` do not lead back to their actor.

## Ask before you send

`explain(app, event, data)` runs the event without sending it.

```ts
import * as f from "@local/fsm"
import { explain } from "@local/fsm/inspect"

const post = f.machine("draft", {
  draft: { submit: "review" },
  review: { approve: "ready", reject: "draft" },
  ready: { publish: "live" },
  live: {},
})
console.log(explain(f.actor(post), "publish"))
// draft for 0 ms
//
// "publish" would be ignored: draft does not take it.
// ready takes it.
// Shortest way there: submit → review, then approve → ready.
```

For an event that the state takes, it names the destination, the data that changes, the work that stops and starts, and each branch of an ordered choice with the reason it was skipped.

## Turn a bug report into a test

`record(app)` keeps what an actor and its children do, as JSON. `check.reproduce` runs it again on a virtual clock, with the recorded replies in place of your services.

```ts
import * as f from "@local/fsm"
import { explain, record } from "@local/fsm/inspect"
import * as check from "@local/fsm/verify"

const lookup = f.task<{ place: string }>()
const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: { lookup: lookup({ done: "ready", fail: "idle" }) },
  ready: f.state<{ place: string }>(),
})

const app = f.actor(search, { tasks: { lookup: async () => ({ place: "" }) } })
const tape = record(app)
if (app.view.state === "idle") await app.view.send.search().tasks.lookup
const report = JSON.stringify(tape)

const found = check.reproduce(search, JSON.parse(report))
console.log(found.status, found.sim.get()) // same { state: "ready", data: { place: "" } }

// After the fix, an empty reply goes back to idle.
const fixed = f.machine("idle", {
  idle: { search: "loading" },
  loading: {
    lookup: lookup({
      done: [f.to("ready", (_, reply) => (reply.place ? reply : f.skip)), "idle"],
      fail: "idle",
    }),
  },
  ready: f.state<{ place: string }>(),
})
const result = check.reproduce(fixed, JSON.parse(report))
if (result.status === "different") console.log(result.why)
// "lookup.done" led to ready then, and leads to idle now
console.log(explain(result.sim, "search"))
```

`sim` is a normal [simulation](testing.md#reproduce-a-race): send it more events, or pass it to `explain`.

In development, call `record` after the bug: the recording already holds the past that `explain` knows. It also takes a view, so `copy(JSON.stringify(record(view)))` works from a component. A production build keeps nothing until `record` runs, and `record` needs the actor itself. For a component, `persist` hands it over:

```tsx
import * as f from "@local/fsm"
import { record, type Recorder } from "@local/fsm/inspect"
import { useMachine } from "@local/fsm/react"

const toggle = f.machine("off", { off: { press: "on" }, on: { press: "off" } })
let tape: Recorder | undefined

export function Toggle({ report }: { report: (json: string) => void }) {
  const view = useMachine(toggle, {
    persist: { key: "toggle", attach: (app) => (tape = record(app)).stop },
  })
  return (
    <>
      <button onClick={() => view.send.press()}>{view.state}</button>
      <button onClick={() => report(JSON.stringify(tape))}>Report a bug</button>
    </>
  )
}
```

- A recording holds the data of every event and state. Remove secrets before it leaves the browser: `JSON.stringify(tape, (key, value) => (key === "password" ? undefined : value))`.
- JSON keeps the name and message of an `Error`, and loses a `Map`, a `Set` or a class instance. A recording passed without JSON keeps them all.
- `record(app, { limit })` keeps at least the last `limit` steps (default 1000). Older ones go in batches, counted in `dropped`, and the rest starts from a saved position. A timer that ran at that moment starts over, so its next deadline can differ.
- `reproduce` accepts a timer that fired up to 100 ms after an event that came later than its deadline, as busy browsers do.
- Outputs are not recorded. Read them in `sim.outputs`.

To look at a recording instead of testing it, [open it in the inspector](visual.md#open-a-recording).

## What it costs

Production bundles hold none of this unless they import `@local/fsm/inspect`, and `pnpm run size` checks it. In development, each actor keeps its last 100 to 400 steps. Under Node, development means that `NODE_ENV` is not `"production"`, so set it on a server.
