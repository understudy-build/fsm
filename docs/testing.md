# Testing and verification

`@local/fsm/verify` keeps static graph checks, breadth-first invariant search, callback interleaving, virtual clocks, and deterministic actor simulation out of production bundles.

| Question                                                    | Tool                                                                      |
| ----------------------------------------------------------- | ------------------------------------------------------------------------- |
| Are any declared states unreachable or terminal?            | `analyze`, `mermaid`                                                      |
| Can a sampled sequence violate an invariant or lose a goal? | [`verify`, `replay`](#verify-reachability-and-invariants)                 |
| Can concurrent callback orders change the outcome?          | [`interleave`](#compare-callback-orders)                                  |
| Does cancellation, timeout, or late delivery behave right?  | [`simulate`, `explore`, `virtualClock`](#simulate-timing-and-child-trees) |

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

## Simulate timing and child trees

Pure `verify` and `replay` test transition tables and can apply both `fail` and `done` in one visit. Use `simulate` and `explore` when cancellation, deadlines, and single-settlement semantics matter ([`examples/quote.ts`](../examples/quote.ts)).

```ts
import { simulate, explore } from "@local/fsm/verify"
import { checkout } from "./quote.js"

const order = simulate(checkout)
const quote = order.job("quote")
order.advance(1999)
quote.reject("offline")
console.log(quote.resolve(0)) // false
console.log(order.pending.length, order.next) // 0 2000
order.advance(1)
console.log(order.get()) // { price: 12, _tag: "priced" }

const result = explore(checkout, {
  events: ["checkout"],
  tasks: { quote: [{ value: 0 }, { error: "offline" }] },
  invariants: {
    positive: ({ get }) => {
      const state = get()
      return state._tag === "waiting" || state.price > 0
    },
  },
})
if (result._tag === "broken") console.log(simulate(checkout, result.trace).steps)
```

- `simulate` starts with one subscriber (`pause()` removes it, `resume()` restores it, `start()` pins work until `stop()`). Drive progress tasks with `job.push(...)`, declared watches with `sim.watch(name, item?)`, and replay any trace with `simulate(model, trace)`; activation IDs prevent old settlements from hitting replacement visits.
- `explore` searches handled public events, sampled task outcomes, task progress samples (`progress: { ... }` for tasks declaring `each`), declared `watch` stream samples (`watch: { ... }`), and jumps to `next` (optionally adding `advances` or `lifecycle` actions). Defaults: `depth: 8`, `maxSchedules: 10_000`.
- When one `advance` triggers multiple timers, `explore` checks invariants and branches between deliveries; tied deadlines otherwise fire in registration order. A `broken` trace can end with `{ advance, through }` to stop mid-instant (call `advance(0)` after replay to fire remaining timers due at that timestamp).
- Use live actor tests for real I/O and wall-clock Promise scheduling.

### Explore a child tree

Supply recursive `children` samples for declared single, conditional, joined, or keyed child machines ([`examples/socket.ts`](../examples/socket.ts)). Each child exposes its own `get`, `send`, `job`, `watch`, `pending`, `streams`, `steps`, `outputs`, and `children` (keyed children as `ReadonlyMap`), while the root owns time, lifecycle, and the trace.

```ts
import { explore, simulate } from "@local/fsm/verify"
import { socket } from "./socket.js"

const side = { events: [{ _tag: "finish", bytes: 3 }], tasks: {} } as const
const result = explore(socket, {
  events: [],
  tasks: {},
  children: { reader: side, writer: side },
  invariants: {
    // Deliberately too strict so the search returns a replayable trace.
    bothOpen: ({ children }) => Boolean(children.reader) === Boolean(children.writer),
  },
})
if (result._tag === "broken") {
  const replay = simulate(socket, result.trace)
  console.log(replay.children.reader?.get(), replay.children.writer?.get())
}
```

Child commands record ancestor names and activation IDs, so replaying a command from a cancelled child visit fails even if that child re-activates. See [`tests/tree.test.ts`](../tests/tree.test.ts) for grandchild task failures.
