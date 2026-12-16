# Testing and verification

Use `@local/fsm/verify` in tests to find a sequence of events that breaks a rule, then replay it without real services or timers.

| Question                                                    | Tool                                                                      |
| ----------------------------------------------------------- | ------------------------------------------------------------------------- |
| Are any declared states unreachable or terminal?            | `analyze`, `mermaid`                                                      |
| Can a sampled sequence violate an invariant or lose a goal? | [`verify`, `replay`](#verify-reachability-and-invariants)                 |
| Can concurrent callback orders change the outcome?          | [`interleave`](#compare-callback-orders)                                  |
| Can a late reply affect a new request?                      | [`simulate`](#reproduce-a-race)                                           |
| Which deadlines and child schedules can break a rule?       | [`simulate`, `explore`, `virtualClock`](#simulate-timing-and-child-trees) |

## Verify reachability and invariants

```ts
import * as f from "@local/fsm"
import * as check from "@local/fsm/verify"

const review = f.machine("draft", {
  draft: { submit: "pending" },
  pending: { approve: "published", reject: "draft", archive: "archived" },
  archived: {},
  published: {},
})

const result = check.verify(review, { goal: (state) => state._tag === "published" })
if (result._tag === "stranded") {
  const steps = check.replay(review, result.trace)
  console.log(steps.map(({ event }) => event._tag)) // ["submit", "archive"]
}
```

- Pass `events` whenever any event takes a payload, including private task/timer replies (`pay.done`, `pay.fail`, `deadline.after`). Always inspect `uncovered` even when `_tag === "checked"`.
- Missing event samples or exhausted bounds return `_tag: "limited"` (defaults: `depth: 32`, `maxStates: 10_000`, `maxSteps: 100_000`).
- `invariants` checks states; `transitions` checks every attempted step including refusals. Both return `_tag: "broken"` with the failing rule name and a shortest replayable trace.
- `check.analyze` and `check.mermaid` inspect declared edges without executing mappers or guards.
- `check.virtualClock()` drives live actor deadlines deterministically without sleeping ([`tests/quote.test.ts`](../tests/quote.test.ts)).
- State deduplication ignores `Map`/`Set` insertion order. Supply `key(state)` for class instances or when collection order matters; two states sharing a key must have identical futures and invariant outcomes.

## Compare callback orders

`check.interleave` tests every valid merge of independent ordered event lanes (with optional fixed `before` and `after` sequences) and stops at the first differing outcome, returning two replayable witness traces on `_tag: "different"` (defaults: `maxSchedules: 10_000`, `maxSteps: 100_000`). See [`corpus.md`](corpus.md#callback-order-needs-a-witness) and [`tests/interleave.test.ts`](../tests/interleave.test.ts).

## Reproduce a race

Switching teams should replace the permissions request and keep the loaded profile. Use [the account example](../examples/account.ts) as `account.ts` beside this snippet. Follow the [setup for local imports](development.md#run-guide-examples-in-a-sibling-app) if you installed the archive.

```ts
import * as check from "@local/fsm/verify"
import { account } from "./account.js"

const page = check.simulate(account)
page.send({ _tag: "load", user: "Ada", team: "A" })
const old = page.job("permissions")
page.job("profile").resolve({ name: "Ada" })
page.advance(500)
page.send({ _tag: "switchTeam", team: "B" })
console.log(old.resolve(["write"])) // false
page.job("permissions").resolve(["read"])
console.log(page.get()) // ready with Ada's profile and read access
```

## Simulate timing and child trees

Pure `verify` and `replay` can apply both `fail` and `done` in one visit. Use `simulate` and `explore` when the first reply should settle the task. This example uses [`quote.ts`](../examples/quote.ts). The deadline supplies a fallback price if the carrier goes offline.

```ts
import * as check from "@local/fsm/verify"
import { checkout } from "./quote.js"

const order = check.simulate(checkout)
const quote = order.job("quote")
order.advance(1999)
quote.reject("offline")
console.log(quote.resolve(0)) // false
console.log(order.pending.length, order.next) // 0 2000
order.advance(1)
console.log(order.get()) // { price: 12, _tag: "priced" }

const result = check.explore(checkout, {
  events: ["checkout"],
  tasks: { quote: [{ value: 0 }, { error: "offline" }] },
  invariants: {
    positive: ({ get }) => {
      const state = get()
      return state._tag === "waiting" || state.price > 0
    },
  },
})
if (result._tag === "broken") console.log(check.simulate(checkout, result.trace).steps)
```

- `simulate` starts with one subscriber (`pause()` removes it, `resume()` restores it, `start()` pins work until `stop()`). Drive progress tasks with `job.push(...)`, declared watches with `sim.watch(name, item?)`, and replay any trace with `simulate(model, trace)`; activation IDs prevent old settlements from hitting replacement visits.
- `explore` searches handled public events, sampled task outcomes, task progress samples (`progress: { ... }` for tasks declaring `each`), declared `watch` stream samples (`watch: { ... }`), and jumps to `next` (optionally adding `advances` or `lifecycle` actions). Defaults: `depth: 8`, `maxSchedules: 10_000`.
- When one `advance` triggers multiple timers, `explore` checks invariants and branches between deliveries; tied deadlines otherwise fire in registration order. A `broken` trace can end with `{ advance, through }` to stop mid-instant (call `advance(0)` after replay to fire remaining timers due at that timestamp).
- A `crashed` result includes the thrown `cause` and the trace that triggered it. A `limited` result means the search reached its depth or schedule budget.
- Use live actor tests for real I/O and promise scheduling.

### Explore a child tree

Supply recursive `children` samples for declared single, conditional, joined, or keyed child machines ([`examples/socket.ts`](../examples/socket.ts)). Each child exposes its own `get`, `send`, `job`, `watch`, `pending`, `streams`, `steps`, `outputs`, and `children` (keyed children as `ReadonlyMap`), while the root owns time, lifecycle, and the trace.

```ts
import * as check from "@local/fsm/verify"
import { socket } from "./socket.js"

const side = { events: [{ _tag: "finish", bytes: 3 }], tasks: {} } as const
const result = check.explore(socket, {
  events: [],
  tasks: {},
  children: { reader: side, writer: side },
  invariants: {
    // Deliberately too strict so the search returns a replayable trace.
    bothOpen: ({ children }) => Boolean(children.reader) === Boolean(children.writer),
  },
})
if (result._tag === "broken") {
  const replay = check.simulate(socket, result.trace)
  console.log(replay.children.reader?.get(), replay.children.writer?.get())
}
```

Child commands record ancestor names and activation IDs, so replaying a command from a cancelled child visit fails even if that child re-activates. See [`tests/tree.test.ts`](../tests/tree.test.ts) for grandchild task failures.
