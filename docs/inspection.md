# Ask a machine or an actor

Use `explain` from `@understudy-build/fsm/inspect` to see what a machine does, why an actor is stuck or why a click was ignored. Development builds keep recent history for every actor.

| Question                                                     | Call                                                           |
| ------------------------------------------------------------ | -------------------------------------------------------------- |
| What does this machine do in every state?                    | [`explain(machine)`](#read-a-machine)                          |
| Why is the screen stuck? What tasks/timers is it waiting on? | [`explain(app)`](#read-the-state-of-an-actor)                  |
| Why did this click do nothing?                               | [`explain(step)`](#follow-one-send) on the original send       |
| What would happen if I sent this event right now?            | [`explain(app, "save", data)`](#ask-before-you-send)           |
| Which actors are currently alive and where were they made?   | `explain()`                                                    |
| How do I turn a user's bug report into a deterministic test? | [`record` + `check.reproduce`](#turn-a-bug-report-into-a-test) |

The [visual inspector](visual.md) shows the same history on a live diagram over your app.

`explain` returns a plain string so you can print it in DevTools, a failed test, or an error log. Pass whatever you have: a machine, an actor, a child, a `useMachine` view, `view.send`, the return value of a send, or a [simulation](testing.md).

## Read a machine

`explain(machine)` summarizes every state, event, task, and timer without running anything (works in production builds too). Pass a second argument (`explain(machine, "pick")`) to filter to one event or task:

```ts
import * as f from "@understudy-build/fsm"
import { explain } from "@understudy-build/fsm/inspect"

const booking = f.machine("browsing", {
  browsing: { pick: "holding" },
  holding: f.on(f.data<{ seat: string; guests: number }>, {
    pick: f.to("holding"), // re-enters holding -> restarts both hold and expiry
    invite: f.stay(({ seat, guests }) => ({ seat, guests: guests + 1 })), // leaves hold running (seat unchanged)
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

## Read the state of an actor

Unlike an event logger (which only shows events that happened), `explain(app)` also shows **Not running** — timers and tasks that did NOT start because a `when` guard returned `false`:

```ts
import * as f from "@understudy-build/fsm"
import { explain } from "@understudy-build/fsm/inspect"

const checkout = f.machine(
  { state: "cart", data: { retries: 0 } },
  {
    cart: f.on(f.data<{ retries: number }>, { pay: f.to("paying", (data) => data) }),
    paying: f.on(f.data<{ retries: number }>, {
      charge: f.task({
        done: "paid",
        fail: f.to("paying", ({ retries }) => ({ retries: retries + 1 })),
      }),
      // Bug: only runs when retries === 0, so a retry never times out!
      timeout: f.after(8000, { when: ({ retries }) => retries === 0, next: "expired" }),
    }),
    paid: {},
    expired: {},
  },
)

let calls = 0
const app = f.actor(checkout, {
  tasks: {
    // 1st attempt fails (503); 2nd attempt hangs forever.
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

- `Waiting for` lists active tasks, streams, children, and remaining time on every running timer.
- Pass a child (`explain(app.children.upload)`) to inspect only that child's history.
- `explain` evaluates guards and transition functions without mutating the actor.

## Follow one send

Wrap a send call directly in `explain(...)` to see whether it was accepted, ignored, refused by a branch, or dropped because its `view` was stale:

```ts
import * as f from "@understudy-build/fsm"
import { explain } from "@understudy-build/fsm/inspect"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.on(f.data<string>, { search: f.to("loading"), cancel: "idle" }),
})

const app = f.actor(search)
app.attempt("search", "Paris")
const paris = app.view // view from the "Paris" visit
app.attempt("search", "Lyon") // starts a new visit, invalidating `paris`

if (paris.state === "loading") console.log(explain(paris.send.cancel()))
// cancel, just now
// Dropped: it was sent from an earlier loading, which "search" had ended just before.
// The actor was in loading "Lyon" when it arrived.
// Read the view again before you send: loading takes search, cancel.
//
// Now loading "Lyon" for 0 ms
```

Pass the direct return value of `view.send.<event>(...)` — cloned steps and `actor.attempt(...)` do not carry the link back to the actor.

## Ask before you send

`explain(app, event, data)` simulates an event dry-run without changing the actor. If the current state ignores it, it even tells you the shortest path to a state that accepts it:

```ts
import * as f from "@understudy-build/fsm"
import { explain } from "@understudy-build/fsm/inspect"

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

When the current state accepts the event, `explain` shows the destination, changed data, stopped/started work, and why any earlier branches in an array were skipped.

## Turn a bug report into a test

`record(app)` captures an actor's events, task replies, and timings as plain JSON. `check.reproduce(machine, recording)` replays that exact session on a virtual clock without calling your real APIs — ideal for regression tests:

```ts
import * as f from "@understudy-build/fsm"
import { explain, record } from "@understudy-build/fsm/inspect"
import * as check from "@understudy-build/fsm/verify"

const place = f.data<{ place: string }>
const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: { lookup: f.task({ done: "ready", fail: "idle" }) },
  ready: place,
})

// 1. Record a buggy session (empty `place: ""` mistakenly entered `ready`).
const app = f.actor(search, { tasks: { lookup: async () => ({ place: "" }) } })
const tape = record(app)
if (app.view.state === "idle") await app.view.send.search().tasks.lookup
const report = JSON.stringify(tape)

// 2. Reproduce the exact bug against the original machine.
const found = check.reproduce(search, JSON.parse(report))
console.log(found.status, found.sim.get()) // same { state: "ready", data: { place: "" } }

// 3. Fix the machine so empty replies return to `idle`, then replay the same recording to verify the fix.
const fixed = f.machine("idle", {
  idle: f.on(f.discard, { search: "loading" }),
  loading: {
    lookup: f.task(place, {
      done: [f.to("ready", (_, reply) => (reply.place ? reply : f.skip)), "idle"],
      fail: "idle",
    }),
  },
  ready: place,
})
const result = check.reproduce(fixed, JSON.parse(report))
if (result.status === "different") console.log(result.why)
// "lookup.done" led to ready then, and leads to idle now
console.log(explain(result.sim, "search"))
```

`result.sim` is a normal [simulation](testing.md#reproduce-a-race): you can send further events or inspect it with `explain`.

In development, `record(view)` can be called **after** a bug occurs (because dev builds keep recent history automatically). In production, nothing is recorded until `record(app)` attaches — pass a custom `persist.attach` hook to `useMachine` if you want a "Report a bug" button in production:

```tsx
import * as f from "@understudy-build/fsm"
import { record, type Recorder } from "@understudy-build/fsm/inspect"
import { useMachine } from "@understudy-build/fsm/react"
import { useRef } from "react"

const toggle = f.machine("off", { off: { press: "on" }, on: { press: "off" } })

export function Toggle({ report }: { report: (json: string) => void }) {
  const tape = useRef<Recorder | null>(null)
  const view = useMachine(toggle, {
    persist: {
      key: "toggle",
      attach(app) {
        const recording = record(app)
        tape.current = recording
        return () => {
          recording.stop()
          tape.current = null
        }
      },
    },
  })
  function reportBug() {
    if (tape.current) report(JSON.stringify(tape.current))
  }
  return (
    <>
      <button onClick={() => view.send.press()}>{view.state}</button>
      <button onClick={reportBug}>Report a bug</button>
    </>
  )
}
```

- **Sanitize secrets**: recordings contain every event and state payload. Strip sensitive keys before sending them off the device: `JSON.stringify(tape.current, (key, value) => (key === "password" ? undefined : value))`.
- **Clock**: `recording.since` holds the time of the actor's clock at the start. A replay starts its virtual clock there, so a `deadline` keeps its timestamp, and `sim.now` tells the original time.
- **Serialization limits**: JSON keeps `Error` names and messages, but drops `Map`, `Set`, and class prototypes (in-memory recordings preserve them). Outputs are not recorded (read them on `sim.outputs`).
- **Retention & timing**: `record(app, { limit })` retains at least `limit` steps (default `1000`), dropping older batches from a saved checkpoint (`dropped` counts trimmed steps; timers running at the cut point keep their remaining time). `reproduce` tolerates timers firing up to 100 ms late in busy browsers.
- **Time without a subscriber**: the clock of a recording starts with the first subscriber. `subscribed` tells whether the actor had a subscriber when the recording began. `actors` lists it with the children alive then, and whether the work of each had begun. `reproduce` runs no new work until an actor without a subscriber resumes, and gives it the children it kept.
- You can also [open any recording inside the visual inspector](visual.md#open-a-recording).

## What it costs

Production bundles include the event journal only when you import `@understudy-build/fsm/inspect` or `@understudy-build/fsm/visual`. The bundle check verifies this with `pnpm run bench:size`. In development (`NODE_ENV !== "production"` in Node), each actor buffers its last 100–400 steps in memory.
