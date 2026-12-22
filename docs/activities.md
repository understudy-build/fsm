# Specialized work

Use [named tasks](work.md#await-a-subset-of-tasks) for a fixed set of independent services. Use a [batch](#batches-and-automatic-transitions) to run the same service for a list of IDs, a [resource](#compensating-resource-cleanup) to pair acquisition with release, or a [watch](#streams-and-subscriptions) for an open-ended subscription.

## Batches and automatic transitions

A send that starts a batch gets one promise for the whole list, such as `send.retry().tasks.check`.

```ts
import { batch, type Item } from "@local/fsm/batch"
import * as f from "@local/fsm"
import * as check from "@local/fsm/verify"

const build = f.machine("testing", {
  testing: {
    check: batch<number>()(["unit", "api"], {
      done: f.to("review", (_, counts) => counts),
      fail: f.to("failed", (_, { id }) => id),
    }),
  },
  review: f.state<readonly Item<string, number>[]>()({
    pass: f.when((counts) => counts.every((item) => item.value === 0), "passed"),
    retry: "testing",
  }),
  failed: f.state<string>()({ retry: "testing" }),
  passed: {},
})
const run = check.simulate(build)
run.job("check", "api").resolve(0)
run.job("check", "unit").resolve(0)
console.log(run.get().state) // passed
```

- Bind the service as `tasks.check: (id, { id, signal }) => Promise<number>`. `done` receives `{ id, value }` items in the order of the list, whatever order they finish in.
- The first rejection aborts the others and sends `{ id, cause }` to `fail`. The promise resolves with the same object in `error`.
- IDs are distinct strings or safe integers. A duplicate throws `TypeError` before the transition commits. An empty list succeeds with `[]`.
- Pass a field name, `batch<number>()("ids", { ... })`, to read the IDs from the state's data. Any change in the IDs or their order replaces the batch.

### Compute the IDs

Pass the routes as a callback so that TypeScript infers the ID type before it checks the mappers.

```ts
import { batch } from "@local/fsm/batch"
import * as f from "@local/fsm"

type Job = { id: "unit" | "api"; enabled: boolean }
const checks = f.machine("idle", {
  idle: { run: "testing" },
  testing: f.state<{ jobs: readonly Job[] }>()({
    check: batch<number>()(
      ({ jobs }) => jobs.filter((job) => job.enabled).map((job) => job.id),
      ({ to }) => ({
        done: to("done", (_, items) => ({ total: items.reduce((n, item) => n + item.value, 0) })),
        fail: to("failed", (_, { id }) => ({ id })),
      }),
    ),
  }),
  done: f.state<{ total: number }>()({}),
  failed: f.state<{ id: Job["id"] }>()({}),
})
```

### Skip a state with `f.when`

In the first example, `f.when` leaves `review` as soon as every count is zero. Subscribers never see the skipped state and its tasks never start.

- Rules run in declaration order, again in each state they reach, until none matches. A refusal moves on to the next rule.
- A cycle throws `RangeError` before the transition commits: on return to a state without data, or after 1,000 automatic transitions.

## Compensating resource cleanup

Use `f.resource<Receipt>()` when something acquired must be released on exit, key change, pause or stop. Here the reservation succeeds after the user has left, and is released anyway.

```ts
import * as f from "@local/fsm"
import * as check from "@local/fsm/verify"

const booking = f.machine("idle", {
  idle: { book: "open" },
  open: f.state<{ room: string; receipt?: string }>()({
    close: "idle",
    reserve: f.resource<string>()({
      input: "room",
      done: f.stay(({ room }, receipt) => ({ room, receipt })),
      fail: "idle",
    }),
  }),
})
const visit = check.simulate(booking)
visit.send("book", { room: "A" })
const pending = visit.job("reserve")
visit.send("close")
pending.resolve("receipt-1")
const release = visit.job("reserve.release")
console.log(release.input) // receipt-1
release.resolve()
```

- Bind two services: `tasks.reserve` acquires and `tasks["reserve.release"]` releases. The release gets its own `AbortSignal`, so leaving the state does not abort it.
- A failed release goes to `onError` as `f.ReleaseFailed`, with `resource`, `receipt`, `cause` and a `retry()` that works once per failure.
- Receipts live in memory. If a release must survive a reload, store the receipt yourself.
- Resuming from a pause acquires again.

## Streams and subscriptions

Use `f.watch<Value>()` for a source that keeps sending: a socket, an event listener, or one subscription per item. For a request that reports progress and then settles, use [a task with `each`](work.md#choose-when-work-restarts).

```ts
import * as f from "@local/fsm"

const scores = f.machine(
  "live",
  { games: ["A", "B"], points: {} },
  {
    live: f.state<{ games: readonly string[]; points: Record<string, number> }>()({
      show: f.stay(({ points }, { games }: { games: readonly string[] }) => ({ games, points })),
      feed: f.watch<number>()("games", {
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

- With keys, as above, each distinct `string`, finite `number` or `bigint` has its own subscription. `each` receives `{ id, value }` and `fail` receives `{ id, cause }`. Removing a key ends its subscription, and adding it back starts a fresh one.
- Without keys, `f.watch<Value>()({ each })` runs one subscription and passes the value itself. Like a task, it [needs `input` or `key`](work.md#declare-input-or-key-when-the-data-can-change) when another edge can change its state. For a tagged union of messages, use `by` and `match` in place of `each`.
- The runner can return a cleanup function. Besides `push`, it receives `signal`, `get()` for the latest data, `after(ms, value)` for a delayed push, and `fail(error)` when the watch has a `fail` route.
- To keep a subscription across sibling states, declare it in [`f.group` or `f.nest`](composition.md#nest-states-and-restore-history).

| Pattern                             | Reference                                                                                                   |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| One-shot request with progress      | [`examples/search.ts`](../examples/search.ts) (`f.task<readonly string[], number>()` with `each`)           |
| Shared media listener across states | [`examples/video.ts`](../examples/video.ts) (`f.watch` declared in `f.group`)                               |
| Subscription per visible item       | [`examples/scoreboards.ts`](../examples/scoreboards.ts) (keyed `f.watch<number>()("games", ...)`)           |
| Queued edits behind an active write | [`examples/documents.ts`](../examples/documents.ts) (conditional `when` on separate `f.after` and `f.task`) |
