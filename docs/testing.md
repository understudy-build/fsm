# Testing and verification

`@local/fsm/verify` runs a machine in tests with a virtual clock and tasks you settle by hand, in the order you choose. It can also search for the order of events that breaks a rule.

| Question                                                    | Tool                                                        |
| ----------------------------------------------------------- | ----------------------------------------------------------- |
| Can a late reply affect a new request?                      | [`simulate`](#reproduce-a-race)                             |
| Does this bug report from production still happen?          | [`reproduce`](inspection.md#turn-a-bug-report-into-a-test)  |
| Which timings and replies can break a rule?                 | [`explore`](#simulate-timing-and-child-trees)               |
| Can a sequence of events break a rule or get stuck?         | [`verify`, `replay`](#verify-reachability-and-invariants)   |
| Does the order of independent callbacks change the outcome? | [`interleave`](#compare-callback-orders)                    |
| Are any declared states unreachable or terminal?            | [`analyze`, `mermaid`](#verify-reachability-and-invariants) |

## Reproduce a race

```ts
import * as f from "@local/fsm"
import * as check from "@local/fsm/verify"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<string>()({
    search: f.to("loading"),
    lookup: f.task({ done: "ready", fail: "idle" }),
  }),
  ready: f.state<string>(),
})

const page = check.simulate(search)
page.send("search", "Paris")
const paris = page.job("lookup")
page.send("search", "Lyon")
console.log(paris.resolve("Eiffel Tower")) // false
page.job("lookup").resolve("Fourvière")
console.log(page.get()) // { state: "ready", data: "Fourvière" }
```

`resolve` and `reject` return `false` when the reply comes too late to count. Real I/O and promise scheduling still need a test with `f.actor`: pass `check.virtualClock()` as its `clock` to avoid sleeping ([`tests/quote.test.ts`](../tests/quote.test.ts)).

## Simulate timing and child trees

`explore` tries sampled events, task outcomes and timers in every order. This example uses [`quote.ts`](../examples/quote.ts), where a deadline supplies a fallback price if the carrier goes offline. If you installed the archive, [copy the file first](development.md#run-guide-examples-in-a-sibling-app).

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
console.log(order.get()) // { state: "priced", data: { price: 12 } }

const result = check.explore(checkout, {
  events: ["checkout"],
  tasks: { quote: [{ value: 0 }, { error: "offline" }] },
  invariants: {
    positive: ({ get }) => {
      const { data } = get()
      return !data || data.price > 0
    },
  },
})
if (result.status === "broken") console.log(check.simulate(checkout, result.trace).steps)
```

- A `broken` or `crashed` result has a `trace`. Replay it with `simulate(model, trace)`.
- `limited` means the search ran out of `depth` (default 8) or `maxSchedules` (default `10_000`).
- `explore` jumps from one timer to the next. Pass `advances: [ms]` to try other delays and `lifecycle: ["pause", "resume"]` to try losing and regaining the last subscriber.
- Sample progress with `progress` and streams with `watch`. In a simulation, drive them with `job.push(value)` and `sim.watch(name, key?)`.
- When one `advance` fires several timers, `explore` checks the rules between them. Its trace can end with `{ advance, through }`, which stops partway. Call `advance(0)` after replaying it to fire the remaining timers.

### Explore a child tree

Sample each child under its name, as deep as the tree goes. This example uses [`socket.ts`](../examples/socket.ts). In a simulation each child has the same methods as the root, except that only the root controls time and holds the trace.

```ts
import * as check from "@local/fsm/verify"
import { socket } from "./socket.js"

const side = { events: [{ type: "finish", data: { bytes: 3 } }], tasks: {} } as const
const result = check.explore(socket, {
  events: [],
  tasks: {},
  children: { reader: side, writer: side },
  invariants: {
    // Deliberately too strict so the search returns a replayable trace.
    bothOpen: ({ children }) => Boolean(children.reader) === Boolean(children.writer),
  },
})
if (result.status === "broken") {
  const replay = check.simulate(socket, result.trace)
  console.log(replay.children.reader?.get(), replay.children.writer?.get())
}
```

Sample [regions](composition.md#run-regions-that-share-events) the same way, under `children`. Sample an event that several regions handle once, in the `events` of the root.

Each start of a child gets its own number in a trace, so a command recorded for one that closed does not replay on its replacement.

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

const result = check.verify(review, { goal: ({ state }) => state === "published" })
if (result.status === "stranded") {
  const steps = check.replay(review, result.trace)
  console.log(steps.map(({ event }) => event.type)) // ["submit", "archive"]
}
```

`verify` runs mappers without an actor, so it needs no tasks or timers. It treats a reply as an ordinary event and can deliver both `pay.fail` and `pay.done` without entering the state again. Use `explore` when the first reply must settle the task.

- If any event carries data, pass sample `events`, including replies: `events: [{ type: "pay.done", data: "R-7" }, { type: "pay.fail", data: "offline" }, "deadline.after"]`. Traces use the same shape.
- Read `uncovered` even when `status` is `"checked"`: it lists the edges no sample reached.
- `invariants` check states and `transitions` check every attempted step, refusals included. Either returns `status: "broken"` with the name of the rule and a shortest trace. A mapper that throws returns `"crashed"` with its trace.
- `status: "limited"` means a sample is missing or a bound was reached (defaults: `depth: 32`, `maxStates: 10_000`, `maxSteps: 100_000`).
- States are compared by value. Pass `key(state)` for class instances, or when the order of a `Map` or `Set` matters. Two states with the same key must behave the same from then on.
- Events of [regions](composition.md#run-regions-that-share-events) count as one edge each, from the state to itself. `uncovered`, `analyze` and `mermaid` do not look inside, so check the machine of each region too. `invariants` see every combination that the samples reach.
- `check.analyze` and `check.mermaid` read the declared edges without running mappers.

## Compare callback orders

`check.interleave` runs every merge of independent event feeds (`lanes`), keeping the order within each feed. It stops at the first difference and returns two traces to replay (`status: "different"`). Optional `before` and `after` events run around every merge. The number of merges grows fast, so pass only the callbacks in question (defaults: `maxSchedules: 10_000`, `maxSteps: 100_000`).

[A release pipeline](corpus.md#callback-order-needs-a-witness) shows a bug found this way.
