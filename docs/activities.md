# Specialized work

Start with one task per request. Choose the declaration by how the work ends and who provides it.

| Work                                                        | Declare                                                               | Import from                        |
| ----------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------- |
| One promise with a default service                          | [`f.run`](work.md#infer-state-data-from-a-service)                    | `@understudy-build/fsm`            |
| One promise with a required implementation                  | [`f.task`](work.md#read-a-task-outcome)                               | `@understudy-build/fsm`            |
| The same request for a changing list of IDs                 | [`batch`](#batches)                                                   | `@understudy-build/fsm/activities` |
| An acquisition that needs cleanup even after a late success | [`acquire`](#compensating-resource-cleanup)                           | `@understudy-build/fsm/activities` |
| Work on a socket, a node or a player that the app owns      | [`r.resource`](#borrow-what-the-app-owns)                             | `@understudy-build/fsm/resources`  |
| A one-off effect that a step starts                         | [`call`](#borrow-what-the-app-owns)                                   | `@understudy-build/fsm/activities` |
| A stream or subscription with repeated updates              | [`watch`](#streams-and-subscriptions)                                 | `@understudy-build/fsm/activities` |
| A fixed expiry or a quiet period                            | [`deadline` or `debounce`](timing.md#absolute-deadlines-and-debounce) | `@understudy-build/fsm/activities` |

For several known requests, [declare each task on the same state](work.md#await-a-subset-of-tasks). A batch collects one ordered result for the whole list.

## Batches

Run one async function for a list of IDs. A send that enters the state gets a single promise for the whole batch (`send.retry().tasks.check`).

```ts
import * as f from "@understudy-build/fsm"
import { batch } from "@understudy-build/fsm/activities"
import * as check from "@understudy-build/fsm/verify"

const build = f.machine("testing", {
  testing: {
    // The IDs give each job the inferred input type "unit" | "api".
    check: batch<number>()(["unit", "api"], {
      done: [
        // Each item is `{ id, value }`. Skip to `review` if any check reported failures (!== 0).
        f.to("passed", (_, counts) =>
          counts.some(({ value }) => value !== 0) ? f.skip : undefined,
        ),
        "review",
      ],
      // First rejection aborts sibling jobs and passes `{ id, cause }` to `fail`.
      fail: f.to("failed", (_, { id }) => id),
    }),
  },
  // TypeScript infers readonly Item<"unit" | "api", number>[] in input order.
  review: { retry: "testing" },
  failed: { retry: "testing" }, // The mapper keeps just the ID, "unit" | "api".
  passed: {},
})

const run = check.simulate(build)
// Even if "api" finishes first, the item for "unit" comes first in the result.
run.job("check", "api").resolve(2)
run.job("check", "unit").resolve(0)
console.log(run.get()) // { state: "review", data: [{ id: "unit", value: 0 }, { id: "api", value: 2 }] }
```

- On a live actor, supply `tasks.check`. It receives the item ID and a scope with an `AbortSignal`, and returns a `Promise<number>`.
- The first rejection aborts the other items and sends `{ id, cause }` to `fail` (and resolves the task promise with `{ status: "failed", error: { id, cause } }`).
- IDs must be distinct strings or safe integers (duplicates throw `TypeError` before the transition commits). An empty list succeeds immediately with `[]`.
- To read IDs from state data, pass a field name: `batch<number>()("ids", { ... })`. Any change to the IDs or their order cancels and replaces the batch.

### Compute the IDs

Pass a function to derive the IDs. TypeScript infers their union before it checks your `done` and `fail` mappers:

```ts
import * as f from "@understudy-build/fsm"
import { batch } from "@understudy-build/fsm/activities"

type Job = { id: "unit" | "api"; enabled: boolean }

export const checks = f.machine("idle", {
  idle: { run: "testing" },
  testing: f.on(f.data<{ jobs: readonly Job[] }>, {
    check: batch<number>()(({ jobs }) => jobs.filter((job) => job.enabled).map((job) => job.id), {
      done: f.to("done", (_, items) => ({ total: items.reduce((n, item) => n + item.value, 0) })),
      // `id` is inferred as `"unit" | "api"` here.
      fail: f.to("failed", (_, { id }) => ({ id })),
    }),
  }),
  done: {}, // TypeScript infers { readonly total: number }.
  failed: {}, // The failure mapper preserves { readonly id: "unit" | "api" }.
})
```

## Compensating resource cleanup

With a plain `f.task`, leaving a state aborts the `AbortSignal`, but if the remote server already committed a reservation before seeing the abort, that receipt is lost. `acquire<Receipt>()` pairs acquisition with a guaranteed release — even when the acquisition resolves **after** the user left:

```ts
import * as f from "@understudy-build/fsm"
import { acquire } from "@understudy-build/fsm/activities"
import * as check from "@understudy-build/fsm/verify"

const booking = f.machine("idle", {
  idle: { book: "open" },
  open: f.on(f.data<{ room: string; receipt?: string }>, {
    close: "idle",
    // Acquires via `tasks.reserve`, releases via `tasks["reserve.release"]` on exit, key change, pause, or stop.
    reserve: acquire<string>()({
      input: "room",
      done: f.stay(({ room }, receipt) => ({ room, receipt })),
      fail: "idle",
    }),
  }),
})

const visit = check.simulate(booking)
visit.send("book", { room: "A" })
const pending = visit.job("reserve")

// User closes the screen before the reservation finishes.
visit.send("close")
// Server still responds with a receipt -> actor automatically runs `reserve.release` to clean it up.
pending.resolve("receipt-1")
const release = visit.job("reserve.release")
console.log(release.input) // receipt-1
release.resolve()
```

- Provide both functions on `tasks`: `tasks.reserve` acquires, and `tasks["reserve.release"]` releases. Release receives its own fresh `AbortSignal` so exiting the state does not abort cleanup.
- If release throws or rejects, `onError` receives a `ReleaseFailed` error with `resource`, `receipt`, `cause`, and a one-shot `retry()` method.
- Receipts live in memory only. If cleanup must survive a page reload or process crash, persist the receipt yourself.
- Resuming a paused (`run: "observed"`) actor acquires the resource again.

## Borrow what the app owns

A room can stay joined while its socket disconnects and reconnects. Declare the connection with
`r.resource` and give the actor a slot. The room decides what to do. The connection manager decides
when a socket is available and remains responsible for closing it.

Share the resource declaration across states. Each state picks the operations it needs from
`@understudy-build/fsm/resources`. An app that only calls `r.call` can leave the watch runner out of its bundle.

```ts
import * as f from "@understudy-build/fsm"
import * as r from "@understudy-build/fsm/resources"

type Link = {
  join: (room: string, hear: (text: string) => void) => () => void
  post: (text: string) => Promise<number>
}
type Room = { room: string; heard: readonly string[]; problem?: string }
const link = r.resource("link", f.data<Link>)

const chat = f.machine(
  { state: "joined", data: { room: "lobby", heard: [] } },
  {
    joined: f.on(f.data<Room>, {
      // Lasts as long as the state. Each new connection gets a subscription of its own.
      feed: r.watch(link, f.data<string>)((wire, { input, push }) => wire.join(input, push), {
        input: "room",
        each: f.stay((room, text) => ({ ...room, heard: [...room.heard, text] })),
      }),
      // Happens once, when a step starts it.
      say: f.stay((room, text: string) => f.start({ write: text }, room)),
      write: r.call(link)((wire, { input }) => wire.post(input), {
        input: f.data<string>,
        fail: f.stay((room, { kind, input }) => ({ ...room, problem: `${kind}: ${input}` })),
      }),
    }),
  },
)

const connection = r.slot<Link>()
const app = f.actor(chat, { resources: { link: connection } })
app.attempt("say", "Hello")
console.log(app.get().data.problem) // unavailable: Hello

const detach = connection.attach({
  join(room, hear) {
    hear("Welcome to " + room)
    return () => {}
  },
  post: () => new Promise(() => {}),
})
app.attempt("say", "Hi")
detach()
console.log(app.get().data.heard) // [ 'Welcome to lobby' ]
console.log(app.get().data.problem) // lost: Hi
app.stop()
```

| Declare                                       | Starts                     | With nothing to borrow | When the resource goes                                  |
| --------------------------------------------- | -------------------------- | ---------------------- | ------------------------------------------------------- |
| `r.watch(link, f.data<Value>)(run, { each })` | with the state             | waits                  | ends, and starts again on the next one                  |
| `r.run(link)(run, { done, fail })`            | with the state             | waits                  | fails as `lost`, or runs again with `onLoss: "restart"` |
| `r.call(link)(run, { done, fail })`           | when a step says `f.start` | fails as `unavailable` | fails as `lost`                                         |

- Each `attach` returns a function that withdraws only that publication. An old detach cannot remove a newer connection, even if the manager offers the same socket again.
- Use `f.start("focus", data)` for a call without input or `f.start({ write: text }, data)` to pass input. The second argument is the new state data.
- A call receives the resource first. Its second argument holds `input`, `signal` and `runId`. A call can return a value or a promise. Check `when` against current state data before delivery. Use `unavailable: "ignore"` for ephemeral signals such as typing hints.
- After `lost`, the server may already have acted. A run can opt into `onLoss: "restart"` for repeatable work. A restored run starts again with its saved `runId`. Use a call for a write that should expire on disconnect, and reconcile uncertain writes with the server.
- See the [room machine](../examples/room.ts) for concurrent posts and the [connection manager](../examples/link.ts) for reconnects.
- Calls belong to the visit of the state that the step leads to. Leaving it aborts them. Calls with the same `key` are one intent, so the latest replaces the others. By default all calls of a declaration share one.
- A call without `fail` reports its failure to `onError`. If a borrowed call has no observer to start it, it expires as `unavailable`. A call already in flight can finish while paused. Stopping the actor aborts it.
- An observed actor stops its watches on pause. A borrowed run with the default loss policy finishes its outstanding request, since repeating it might duplicate a write.
- Declare many things under one name with `r.resource("row", { key: f.data<Key>, value: f.data<Value> })`. Each piece of work then says which one with `at`.
- For a call that borrows nothing, import `call` from `@understudy-build/fsm/activities` and use `call(run, options)`.
- A pure step lists its calls in `step.starts` and runs none of them. `simulate(machine)` lends a stand-in, which `sim.withdraw("link")` and `sim.lend("link")` take and give back.
- The borrower never closes a resource. Honour `signal`, because a reference that outlives its loan still works.

## Streams and subscriptions

Use `watch<Value>()` for sources that push multiple values over time, such as WebSockets, media events and store subscriptions. For a single request that reports progress and then finishes, declare [a task with progress](work.md#choose-when-work-restarts) using `f.task({ result: f.data<Result>, progress: f.data<Progress> }, { each, done, fail })`.

```ts
import * as f from "@understudy-build/fsm"
import { watch } from "@understudy-build/fsm/activities"

const scores = f.machine(
  { state: "live", data: { games: ["A", "B"], points: {} } },
  {
    live: f.on(f.data<{ games: readonly string[]; points: Record<string, number> }>, {
      show: f.stay(({ points }, { games }: { games: readonly string[] }) => ({ games, points })),
      // TypeScript infers a string id from games and a number value from watch<number>().
      feed: watch<number>()("games", {
        each: f.stay(({ games, points }, { id, value }) => ({
          games,
          points: { ...points, [id]: value },
        })),
      }),
    }),
  },
)

const pushers = new Map<string, (points: number) => void>()
const app = f.actor(scores, {
  watch: {
    // Each added game starts a subscription. Removing it runs its cleanup.
    feed: (game, { push }) => {
      pushers.set(game, push)
      return () => pushers.delete(game)
    },
  },
})

pushers.get("A")?.(3)
console.log(app.get().data.points) // { A: 3 }
app.stop()
```

- **Keyed watch** (`watch<Value>()("fieldName", ...)` or a selector function): keys must be distinct `string`, finite `number`, or `bigint`. `each` receives `{ id, value }` and `fail` receives `{ id, cause }`.
- **Single watch** (`watch<Value>()({ each })`): runs one subscription and passes `value` directly. Like `f.task`, it [requires `input` or `key`](work.md#declare-input-or-key-when-the-data-can-change) when another edge can mutate the state's data (pass `key: () => 0` if the runner reads latest data via `get()`). For a tagged union of messages, use `by` and `match` instead of `each`.
- A bare target such as `each: "ready"` forwards the pushed value. With `by`, a `match` arm forwards the whole narrowed message. A string label or raw failure selects a state without supplying data unless the destination declares it. For a keyed watch, the payload includes the ID as shown above. A destination with `f.schema` parses the payload, and `f.discard` ignores it.
- The runner's second argument provides `{ push, signal, get, after, fail }`: `get()` reads the latest state data, `after(ms, value)` schedules a delayed push, and `fail(error)` triggers the `fail` route when declared.
- To keep a subscription alive across multiple states, declare it on a [`group` or `nest`](composition.md#nest-states-and-restore-history).

| Pattern                                | Example                                                                                                     |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| One-shot request with progress updates | [`examples/search.ts`](../examples/search.ts) (`progress: f.data<number>` with `each`)                      |
| Shared media listener across states    | [`examples/video.ts`](../examples/video.ts) (`watch` declared in `group`)                                   |
| Subscription per visible item          | [`examples/scoreboards.ts`](../examples/scoreboards.ts) (keyed `watch<number>()("games", ...)`)             |
| Queued edits behind an active write    | [`examples/documents.ts`](../examples/documents.ts) (conditional `when` on separate `f.after` and `f.task`) |

### Keep live handles out of state

Keep the subscription in the watch runner and the values it reports in state. By default, an actor starts work immediately. With `run: "observed"`, the first subscriber starts the watch and the last unsubscribe runs cleanup. The state visit stays open.

```ts
import * as f from "@understudy-build/fsm"
import { watch } from "@understudy-build/fsm/activities"

const ticks = new EventTarget()
const counter = f.machine(
  { state: "active", data: 0 },
  {
    active: f.on(f.data<number>, {
      clock: watch({
        key: () => 0, // Keep the subscription when the count changes.
        each: f.stay((count) => count + 1),
      }),
    }),
  },
)

const app = f.actor(counter, {
  run: "observed",
  watch: {
    clock: (_, { push }) => {
      const tick = () => push()
      ticks.addEventListener("tick", tick)
      return () => ticks.removeEventListener("tick", tick)
    },
  },
})

const unsubscribe = app.subscribe(() => {})
ticks.dispatchEvent(new Event("tick"))
console.log(app.get()) // { state: "active", data: 1 }

unsubscribe()
ticks.dispatchEvent(new Event("tick"))
console.log(app.get()) // { state: "active", data: 1 }

app.subscribe(() => {})
ticks.dispatchEvent(new Event("tick"))
console.log(app.get()) // { state: "active", data: 2 }
app.stop()
```

`view.is("active")` narrows the state's data and actions even while the watch is paused. If a handle must survive a pause, [choose an owner](frameworks.md#choose-who-owns-the-work) that outlives the watch.

If setup finishes after the watch ends, the actor runs the returned cleanup immediately and ignores late calls to `push`. Check `signal.aborted` after an `await` before writing to an external store.
