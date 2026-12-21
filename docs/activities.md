# Specialized work

Use [named tasks](work.md#await-a-subset-of-tasks) for a fixed set of independent services. Use a [batch](#batches-and-automatic-transitions) to run the same service for a list of IDs, a [resource](#compensating-resource-cleanup) to pair acquisition with release, or a [watch](#streams-and-subscriptions) for an open-ended subscription.

## Batches and automatic transitions

Import `batch` from `@local/fsm/batch`. A send that starts a batch gets one named promise for the entire list, such as `send.retry().check`. Each ID uses the same service. Here `f.when` skips the review screen when every check passes.

```ts
import { batch, type Item } from "@local/fsm/batch"
import * as f from "@local/fsm"
import * as check from "@local/fsm/verify"

const build = f.machine("testing", {
  testing: {
    check: batch<number>()(["unit", "api"], {
      done: f.to("review", (_, counts) => ({ counts })),
      fail: f.to("failed", (_, { id }) => ({ id })),
    }),
  },
  review: f.state<{ counts: readonly Item<string, number>[] }>()({
    pass: f.when(({ counts }) => counts.every((item) => item.value === 0), "passed"),
    retry: "testing",
  }),
  failed: f.state<{ id: string }>()({ retry: "testing" }),
  passed: {},
})
const run = check.simulate(build)
run.job("check", "api").resolve(0)
run.job("check", "unit").resolve(0)
console.log(run.get()._tag) // passed
```

- Bind `tasks.check` as `(id, { id, signal }) => Promise<number>`. IDs must be distinct strings or safe integers.
- The first rejection aborts siblings and sends `{ id, cause }` to `fail`. The awaited `failed` result carries the same object in `result.error`, with `id` typed as `"unit" | "api"` here. Success resolves to `readonly Item<K, V>[]` in selection order (`[]` for an empty batch).
- Pass a field name (`batch<number>()("ids", ...)`) to read IDs from state. Any change in IDs or order replaces the batch. For computed IDs, use the callback form so TypeScript infers the ID type before checking mappers.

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

- `f.when` evaluates rules in declaration order and repeats in each destination until no rule matches; only the final settled state starts work. Refusals advance to the next rule and stay out of `f.ReasonOf`.
- Re-entering a dataless state during an automatic chain throws `RangeError` before commit. Stateful chains stop at 1,000 automatic transitions per input (`RangeError`).

## Compensating resource cleanup

Use `f.resource<Receipt>()` when an acquired receipt must be released on exit, key change, pause, or stop.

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
visit.send({ _tag: "book", room: "A" })
const pending = visit.job("reserve")
visit.send("close")
pending.resolve("receipt-1")
const release = visit.job("reserve.release")
console.log(release.input) // receipt-1
release.resolve()
```

Bind acquisition as `tasks.reserve` and cleanup as `tasks["reserve.release"]`. Late receipts go straight to release with an independent `AbortSignal`. Failed releases go to `onError` as `f.ReleaseFailed` (exposing `resource`, `receipt`, `cause`, and a single-use `retry()`). Resuming from a pause acquires a fresh resource; persist recovery data externally if retries must survive a reload.

## Streams and subscriptions

Use `f.watch<Value>()` for ongoing streams, event listeners, or per-key subscriptions, and `f.task<Result, Progress>()` with `each` when a one-shot request emits progress before settling. Both live inside the machine table so `analyze`, `verify`, `simulate`, and `explore` cover them directly.

```ts
import * as f from "@local/fsm"

const scores = f.machine(
  { _tag: "live", games: ["A", "B"] as readonly string[], points: {} as Record<string, number> },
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
const app = f
  .actor(scores, {
    watch: {
      feed: (game, { push }) => {
        pushers.set(game, push)
        return () => pushers.delete(game)
      },
    },
  })
  .start()

pushers.get("A")?.(3)
console.log(app.get().points) // { A: 3 }
app.stop()
```

- Single watches (`f.watch<Value>()({ when?, key?, input?, each | match, fail? })`) receive `(input, { signal, get, push, after, fail })` and return an optional cleanup function. Like tasks, they [need `input` or `key`](work.md#choose-when-work-restarts) when another edge can change their state.
- Keyed watches (`f.watch<Value>()(keys, { when?, each?, fail? })`) run one subscription per distinct `string`, finite `number`, or `bigint` key, passing `{ id, value }` to `each` and `{ id, cause }` to `fail`. Removing and re-adding a key starts a fresh scope and drops stale messages.
- Share a `f.watch`, `f.task`, or `f.after` across sibling states with [`f.group(rows, common)` or `f.nest`](composition.md#nest-states-and-restore-history).

| Pattern                             | Reference                                                                                                   |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| One-shot request with progress      | [`examples/search.ts`](../examples/search.ts) (`f.task<readonly string[], number>()` with `each`)           |
| Shared media listener across states | [`examples/video.ts`](../examples/video.ts) (`f.watch` declared in `f.group`)                               |
| Subscription per visible item       | [`examples/scoreboards.ts`](../examples/scoreboards.ts) (keyed `f.watch<number>()("games", ...)`)           |
| Queued edits behind an active write | [`examples/documents.ts`](../examples/documents.ts) (conditional `when` on separate `f.after` and `f.task`) |
