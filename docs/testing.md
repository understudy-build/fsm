# Testing and verification

Use `simulate` to choose which request finishes first. Use a [live actor](#check-the-abort-signal) to check that a service receives the cancellation signal.

## Reproduce a race

`simulate(machine)` uses a virtual clock and gives you control of every pending task. Even with `f.run`, the simulator never calls the service.

A simulated resource starts available. Use `sim.withdraw("connection")` to disconnect and
`sim.lend("connection")` to reconnect or replace it. Pass a second argument to affect one key.
Each simulated child owns its own supply. Use `sim.job("write")` for a pending call and
`sim.watch("feed")` for a subscription. Both availability changes and replies appear in the trace.
See the [room machine](../examples/room.ts) for the corresponding calls and subscription.

```ts
import * as f from "@understudy-build/fsm"
import * as check from "@understudy-build/fsm/verify"

const lookup = async (city: string) => ({ place: city === "Lyon" ? "Fourvière" : "Eiffel Tower" })
const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: {
    search: f.to("loading"),
    lookup: f.run(lookup, { input: "city", done: "ready", fail: "idle" }),
  },
  ready: {},
})

const page = check.simulate(search)
page.send("search", { city: "Paris" }) // TypeScript infers { city: string } for search.
const paris = page.job("lookup") // The selected input is a string.
console.log(paris.input) // Paris

page.send("search", { city: "Lyon" })
// TypeScript infers { place: string } for resolve from lookup's return type.
console.log(paris.resolve({ place: "Eiffel Tower" })) // false
page.job("lookup").resolve({ place: "Fourvière" })
console.log(page.get()) // { state: "ready", data: { place: "Fourvière" } }
```

`resolve` and `reject` return `false` when a reply arrives too late to count.

## Check the abort signal

The simulator skips the service, so it cannot tell you whether the actor aborted a request. Copy [`city.ts`](../examples/city.ts) beside this test. Both searches start before either promise settles.

```ts
import * as f from "@understudy-build/fsm"

import { search } from "./city.js"

const requests: AbortSignal[] = []
const app = f.actor(search, {
  tasks: {
    async lookup(city, { signal }) {
      requests.push(signal)
      return { place: city }
    },
  },
})

try {
  const paris = app.view.send.search({ city: "Paris" })
  const lyon = app.view.send.search({ city: "Lyon" })
  if (!requests[0]?.aborted || requests[1]?.aborted !== false) {
    throw new Error("Only the Paris request should be aborted")
  }
  if ((await paris.tasks.lookup).status !== "cancelled") throw new Error("Paris was still active")
  await lyon.tasks.lookup
  const result = app.get()
  if (result.state !== "ready" || result.data.place !== "Lyon") throw new Error("Expected Lyon")
} finally {
  app.stop()
}
```

For an actor with timers, pass [`virtualClock()`](timing.md) as `clock` to advance time without sleeping.

## Choose a verification tool

| What you want to test                                          | Helper                                                      |
| -------------------------------------------------------------- | ----------------------------------------------------------- |
| Reproduce an async race                                        | [`simulate`](#reproduce-a-race)                             |
| Replay a production bug as a regression test                   | [`reproduce`](inspection.md#turn-a-bug-report-into-a-test)  |
| Search across timings and task outcomes for a broken rule      | [`explore`](#simulate-timing-and-child-trees)               |
| Find dead ends, unreachable states, or broken transition rules | [`verify`, `replay`](#verify-reachability-and-invariants)   |
| Compare the results of different callback orders               | [`interleave`](#compare-callback-orders)                    |
| Inspect static graph reachability or export a Mermaid diagram  | [`analyze`, `mermaid`](#verify-reachability-and-invariants) |

Searches cover only the samples you supply, within the configured bounds. A `limited` result is inconclusive and may have no trace. After `verify` returns `checked`, inspect `uncovered` for declared edges that no sample exercised.

## Simulate timing and child trees

`explore` searches sampled events, task outcomes and timer ticks in breadth-first order. It stops at the first violation of an **invariant** (a rule that must always hold), a crash or a search limit.

Copy [`quote.ts`](../examples/quote.ts) beside this snippet. A two-second deadline supplies a fallback price if the carrier request fails.

```ts
import * as check from "@understudy-build/fsm/verify"

import { checkout } from "./quote.js"

// 1. Manual simulation: carrier fails at 1,999 ms; 1 ms later the 2,000 ms deadline supplies fallback price 12.
const order = check.simulate(checkout)
const quote = order.job("quote")
order.advance(1999)
quote.reject("offline")
console.log(quote.resolve(0)) // false, already settled
console.log(order.pending.length, order.next) // 0 2000
order.advance(1)
console.log(order.get()) // { state: "priced", data: { price: 12 } }

// 2. Automated search: check whether `price` can ever be <= 0 across sampled outcomes and timers.
const result = check.explore(checkout, {
  events: ["checkout"],
  tasks: { quote: [{ value: 0 }, { error: "offline" }] }, // try a $0 quote and a failure
  invariants: {
    positive: ({ get }) => {
      const { data } = get()
      return !data || data.price > 0
    },
  },
})
// When a rule fails, `result.trace` replays the exact counterexample in `simulate`.
if (result.status === "broken") console.log(check.simulate(checkout, result.trace).steps)
```

- A `"broken"` or `"crashed"` result includes `result.trace`, replayable directly with `check.simulate(model, result.trace)`.
- `"limited"` means the search hit `depth` (default `8`) or `maxSchedules` (default `10_000`).
- `explore` goes on from each situation once, so many machines finish as `"checked"` whatever the `depth`. A rule that reads `steps`, `outputs` or an operation `id` turns this off, because it needs every way to get there. Read `get()`, `pending` and `children` where you can. `now` and `next` also make a search longer.
- `explore` automatically jumps between due timers. Pass `advances: [ms]` to test intermediate times, `lifecycle: ["pause", "resume"]` to test losing/regaining the last subscriber, `progress` to sample task progress pushes, and `watch` for streams (in manual `simulate`, call `job.push(value)` and `sim.watch(name, key?)`).
- Because `explore` checks invariants between timers firing on the same tick, a trace can end with `{ advance, through }`; call `advance(0)` after replaying it to flush remaining timers.

### Explore a child tree

Pass sampled events and task outcomes for each child (or [parallel region](composition.md#run-regions-that-share-events)) under `children`. Copy [`socket.ts`](../examples/socket.ts) beside this snippet.

```ts
import * as check from "@understudy-build/fsm/verify"

import { socket } from "./socket.js"

const side = { events: [{ type: "finish", data: { bytes: 3 } }], tasks: {} } as const
const result = check.explore(socket, {
  events: [],
  tasks: {},
  children: { reader: side, writer: side },
  invariants: {
    // Deliberately too strict (reader can close before writer), so explore finds a replayable trace.
    bothOpen: ({ children }) => Boolean(children.reader) === Boolean(children.writer),
  },
})
if (result.status === "broken") {
  const replay = check.simulate(socket, result.trace)
  console.log(replay.children.reader?.get(), replay.children.writer?.get())
}
```

In a simulation, each child has the same methods as the root (only the root controls the virtual clock and records the trace). Sample events shared by multiple parallel regions once in the root's `events`. Each child start receives a unique ID in traces, so commands for a closed child never replay onto its replacement.

## Verify reachability and invariants

`verify` explores your machine's pure transitions (without starting an actor or tasks) to check whether every reachable state can still reach a `goal` — catching dead ends automatically:

```ts
import * as f from "@understudy-build/fsm"
import * as check from "@understudy-build/fsm/verify"

const review = f.machine("draft", {
  draft: { submit: "pending" },
  pending: { approve: "published", reject: "draft", archive: "archived" },
  archived: {}, // dead end: cannot reach `published`
  published: {},
})

const result = check.verify(review, { goal: ({ state }) => state === "published" })
if (result.status === "stranded") {
  // Replay the shortest trace that leads into the dead end.
  const steps = check.replay(review, result.trace)
  console.log(steps.map(({ event }) => event.type)) // ["submit", "archive"]
}
```

Because `verify` tests pure transitions without an actor, it treats task/timer replies as ordinary events (so it could fire both `pay.fail` and `pay.done` in the same state). Use [`explore`](#simulate-timing-and-child-trees) when single-settlement task semantics or timers matter.

- When any event carries data, pass sample `events`, including task/timer replies (`events: [{ type: "pay.done", data: "R-7" }, { type: "pay.fail", data: "offline" }, "deadline.after"]`).
- Always check `result.uncovered` even when `status === "checked"` — it lists declared edges that no sample exercised.
- `invariants` test every reached state; `transitions` test every attempted step (including refusals). Violations return `status: "broken"` with the rule name and shortest trace; thrown exceptions return `"crashed"`.
- `"limited"` means a sample was missing or a bound was reached (defaults: `depth: 32`, `maxStates: 10_000`, `maxSteps: 100_000`).
- States deduplicate by deep value; pass `key(state)` for class instances or when `Map`/`Set` insertion order matters (equal keys must behave identically afterward).
- For `parallel` states, `invariants` see every sampled region combination, while `uncovered`, `analyze`, and `mermaid` treat the parallel state as one node — verify each region machine separately too.
- `check.analyze(machine)` reports statically `unreachable` and `terminal` states without running any transition functions, and `check.mermaid(machine)` prints a Mermaid state diagram.

## Check a payment across schedules

Use the same checkout to ask two questions. Can each sampled state reach an exit? Can a charge of zero reach `paid`? The first check treats replies as events. The second runs the actor with simulated replies and a five-second timeout.

```ts
import * as f from "@understudy-build/fsm"
import * as check from "@understudy-build/fsm/verify"

const checkout = f.machine(
  { state: "cart", data: { total: 40 } },
  {
    cart: f.on(f.data<{ total: number }>, {
      pay: f.to("paying", (data) => data),
      cancel: "cancelled",
    }),
    paying: f.on(f.data<{ total: number }>, {
      charge: f.task({
        input: "total",
        done: "paid",
        fail: f.to("cart", (data) => data),
      }),
      timeout: f.after(5_000, "cancelled"),
    }),
    paid: f.data<{ charged: number }>,
    cancelled: {},
  },
)

// 1. Check each sampled state for a path to an exit and inspect edge coverage.
const graph = check.verify(checkout, {
  events: [
    "pay",
    "cancel",
    { type: "charge.done", data: { charged: 40 } },
    { type: "charge.fail", data: "declined" },
    "timeout.after",
  ],
  goal: ({ state }) => state === "paid" || state === "cancelled",
})
console.log(graph.status, graph.uncovered.length) // checked 0

// 2. Search across events, task outcomes, and the 5s timer for an invariant violation.
const search = check.explore(checkout, {
  events: ["pay", "cancel"],
  tasks: { charge: [{ value: { charged: 40 } }, { value: { charged: 0 } }, { error: "declined" }] },
  invariants: {
    positiveCharge: ({ get }) => {
      const current = get()
      return current.state !== "paid" || current.data.charged > 0
    },
  },
})
if (search.status === "broken") {
  // Replay the exact failing schedule deterministically on a virtual clock.
  const sim = check.simulate(checkout, search.trace)
  console.log(search.invariant, sim.get()) // positiveCharge { state: "paid", data: { charged: 0 } }
}
```

`checked` covers the supplied samples. A goal means each reached state has **some** path to a goal. To require every declared edge to run in a test, also assert `graph.uncovered.length === 0`. Treat `limited` as inconclusive. A search that hits its budget may have no trace.

## Compare callback orders

`check.interleave` tries merges of ordered event streams (`lanes`) up to the configured limits. It preserves the order within each stream. If two orderings produce different states or outputs, it stops with `status: "different"` and returns both witness traces (optional `before` and `after` events bracket every run; defaults: `maxSchedules: 10_000`, `maxSteps: 100_000`).

See [`examples/release.ts`](../examples/release.ts) and [`tests/interleave.test.ts`](https://github.com/understudy-build/fsm/blob/main/tests/interleave.test.ts) for a release pipeline bug caught with `interleave`.
