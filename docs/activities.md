# Specialized work

`@local/fsm/activities` adds async patterns that `f.task` and `f.after` do not cover. Declare them directly inside a state, just like `f.task`:

- **[Named `f.task`s](work.md#await-a-subset-of-tasks)** — fixed set of independent promises.
- **[`batch`](#batches)** — run the same async function across a dynamic list of IDs.
- **[`resource`](#compensating-resource-cleanup)** — acquire something and guarantee a compensating release even if the user leaves before acquisition finishes.
- **[`watch`](#streams-and-subscriptions)** — open-ended streams, sockets, DOM listeners, or per-key subscriptions (the equivalent of XState's `fromCallback`).
- **[`deadline` / `debounce`](timing.md#absolute-deadlines-and-debounce)** — absolute timestamps and quiet-period timers.

## Batches

Run one async function for a list of IDs. A send that enters the state gets a single promise for the whole batch (`send.retry().tasks.check`).

```ts
import * as f from "@local/fsm"
import { batch, type Item } from "@local/fsm/activities"
import * as check from "@local/fsm/verify"

const build = f.machine("testing", {
  testing: {
    // Runs tasks.check once per ID in parallel; `done` receives results in the original ID order.
    check: batch<number>()(["unit", "api"], {
      done: [
        // Each item is `{ id, value }`. Skip to `review` if any check reported failures (!== 0).
        f.to("passed", (_, counts) => (counts.some(({ value }) => value !== 0) ? f.skip : undefined)),
        f.to("review", (_, counts) => counts),
      ],
      // First rejection aborts sibling jobs and passes `{ id, cause }` to `fail`.
      fail: f.to("failed", (_, { id }) => id),
    }),
  },
  review: f.state<readonly Item<string, number>[]>()({ retry: "testing" }),
  failed: f.state<string>()({ retry: "testing" }),
  passed: {},
})

const run = check.simulate(build)
// Even if "api" finishes before "unit", `done` receives ["unit", "api"] in declaration order.
run.job("check", "api").resolve(0)
run.job("check", "unit").resolve(0)
console.log(run.get().state) // passed
```

- Provide the implementation as `tasks.check: (id, { id, signal }) => Promise<number>`.
- The first rejection aborts the other items and sends `{ id, cause }` to `fail` (and resolves the task promise with `{ status: "failed", error: { id, cause } }`).
- IDs must be distinct strings or safe integers (duplicates throw `TypeError` before the transition commits). An empty list succeeds immediately with `[]`.
- To read IDs from state data, pass a field name: `batch<number>()("ids", { ... })`. Any change to the IDs or their order cancels and replaces the batch.

### Compute the IDs

When deriving IDs with a function, wrap the routes in a callback `({ to }) => ({ ... })` so TypeScript infers the narrowed ID union before checking your `done` and `fail` functions:

```ts
import * as f from "@local/fsm"
import { batch } from "@local/fsm/activities"

type Job = { id: "unit" | "api"; enabled: boolean }

const checks = f.machine("idle", {
  idle: { run: "testing" },
  testing: f.state<{ jobs: readonly Job[] }>()({
    check: batch<number>()(
      ({ jobs }) => jobs.filter((job) => job.enabled).map((job) => job.id),
      ({ to }) => ({
        done: to("done", (_, items) => ({ total: items.reduce((n, item) => n + item.value, 0) })),
        // `id` is inferred as `"unit" | "api"` here.
        fail: to("failed", (_, { id }) => ({ id })),
      }),
    ),
  }),
  done: f.state<{ total: number }>(),
  failed: f.state<{ id: Job["id"] }>(),
})
```

## Compensating resource cleanup

With a plain `f.task`, leaving a state aborts the `AbortSignal`, but if the remote server already committed a reservation before seeing the abort, that receipt is lost. `resource<Receipt>()` pairs acquisition with a guaranteed release — even when the acquisition resolves **after** the user left:

```ts
import * as f from "@local/fsm"
import { resource } from "@local/fsm/activities"
import * as check from "@local/fsm/verify"

const booking = f.machine("idle", {
  idle: { book: "open" },
  open: f.state<{ room: string; receipt?: string }>()({
    close: "idle",
    // Acquires via `tasks.reserve`, releases via `tasks["reserve.release"]` on exit, key change, pause, or stop.
    reserve: resource<string>()({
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

## Streams and subscriptions

`watch<Value>()` is the equivalent of XState's `fromCallback` actor: use it for sources that push multiple values over time (WebSockets, media events, store subscriptions, or one subscription per item in a list). For a single request that reports progress and then finishes, use [`f.task<Result, Progress>()` with `each`](work.md#choose-when-work-restarts) instead.

```ts
import * as f from "@local/fsm"
import { watch } from "@local/fsm/activities"

const scores = f.machine(
  { state: "live", data: { games: ["A", "B"], points: {} } },
  {
    live: f.state<{ games: readonly string[]; points: Record<string, number> }>()({
      show: f.stay(({ points }, { games }: { games: readonly string[] }) => ({ games, points })),
      // Keyed watch: maintains one live subscription per ID in `data.games`.
      // Removing a game runs its cleanup; adding a game starts a fresh subscription.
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
    // Runs once per active game ID. Return a cleanup function (like React useEffect / XState fromCallback).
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
- The runner's second argument provides `{ push, signal, get, after, fail }`: `get()` reads the latest state data, `after(ms, value)` schedules a delayed push, and `fail(error)` triggers the `fail` route when declared.
- To keep a subscription alive across multiple states, declare it on a [`group` or `nest`](composition.md#nest-states-and-restore-history).

| Pattern                                | Example                                                                                                     |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| One-shot request with progress updates | [`examples/search.ts`](../examples/search.ts) (`f.task<readonly string[], number>()` with `each`)           |
| Shared media listener across states    | [`examples/video.ts`](../examples/video.ts) (`watch` declared in `group`)                                   |
| Subscription per visible item          | [`examples/scoreboards.ts`](../examples/scoreboards.ts) (keyed `watch<number>()("games", ...)`)             |
| Queued edits behind an active write    | [`examples/documents.ts`](../examples/documents.ts) (conditional `when` on separate `f.after` and `f.task`) |
