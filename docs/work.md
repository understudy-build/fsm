# Background work

Declare tasks, timers, watches, batches, resources, and automatic rules directly on state rows or shared groups so their lifetimes, types, verification, and simulation share one static contract.

| Need                                        | Primitive                                                         |
| ------------------------------------------- | ----------------------------------------------------------------- |
| One-shot async request (with progress)      | [`f.task`](#run-a-request-and-wait-for-a-state)                   |
| Finite union result + relative timer        | [`match` and `f.after`](#match-finite-results-and-set-a-deadline) |
| Debounced save with queued edits            | [Auto-save pattern](#auto-save-while-the-user-keeps-typing)       |
| Absolute timestamp or quiet period          | [`f.deadline`, `f.debounce`](#absolute-deadlines-and-debounce)    |
| Concurrent keyed requests                   | [`f.batch`](#batches-and-automatic-transitions)                   |
| Immediate state-driven transitions          | [`f.when`](#batches-and-automatic-transitions)                    |
| Acquire + guaranteed cleanup on exit        | [`f.resource`](#compensating-resource-cleanup)                    |
| Live streams, subscriptions, or keyed feeds | [`f.watch` and `f.task` `each`](#streams-and-subscriptions)       |

## Run a request and wait for a state

See [the opening search](../README.md#run-a-search) for a runnable `f.task` actor. Re-entering a state aborts the previous request and drops late replies even if the service ignores `signal`.

| Task option                   | Service input       | Restarts on `f.stay` when    |
| ----------------------------- | ------------------- | ---------------------------- |
| Neither `input` nor `key`     | Full state at entry | Never                        |
| `input: "city"`               | Selected field      | Field changes by `Object.is` |
| `input` and an explicit `key` | Selected field      | Key changes by `Object.is`   |

- With `done: "ready"` targeting `f.state<Fields>().pick([...])` or `f.value<T>()`, the service resolves directly to `Fields` (or `T`); plain rows expect `void`. Bare `f.state<Fields>()` requires an explicit mapper (`f.task<string>()({ done: f.to("ready", (_, place) => ({ place })), fail: "failed" })`). Bare projector (`f.state((s) => ...)`) or `f.schema` destinations on a task or timer read the latest source state, not the task result.
- Pass `when: (state) => boolean` to activate a task (or `f.after`) only while the guard holds; when `when` turns `false`, active work aborts. Pass `each` on `f.task<Result, Progress>()` to report intermediate progress through `push(value)` on the service scope before settling.
- Thrown errors and rejected promises reach `fail` as `unknown`.
- Pass `key: () => 0` to keep a keyed write alive across `stay` edits. A settled task stays spent until its key changes, its owner exits, or the actor stops.
- Object keys compare by reference after schema parsing (plain data cloned identically by a schema reuses the prior reference on `stay`). Pass an explicit selector such as `key: ({ query }) => query.city` when only a nested field should trigger restarts.

`f.waitFor(app, "ready")` resolves immediately if `app` is already in `"ready"`. Otherwise it watches every commit, including transient states immediately left by a queued event.

- Waiting does not start work; call `start()` or subscribe first.
- Pass `{ tag: "ready", signal }` to cancel the wait (rejects with `signal.reason`).
- Stopping the actor rejects pending waits with `f.Stopped`. Waits on a [child](composition.md#return-a-child-result-to-its-parent) reject when that child closes.

## Match finite results and set a deadline

Use `match` for exhaustive branching on a string or tagged task result union, and `f.after` for a visit-scoped relative timer.

```ts
import * as f from "@local/fsm"

const invoice = f.state(({ invoice }: { invoice: string }) => ({ invoice }))
const charge = f.task<"paid" | "challenged">()
const payment = f.machine("idle", {
  idle: { pay: "paying" },
  paying: invoice({
    cancel: "idle",
    deadline: f.after(10_000, "expired"),
    pay: charge({
      input: "invoice",
      match: { paid: "paid", challenged: "confirming" },
      fail: "failed",
    }),
  }),
  confirming: invoice({ cancel: "idle" }),
  paid: invoice({}),
  failed: invoice({}),
  expired: invoice({}),
})

const checkout = f.actor(payment, {
  tasks: {
    async pay(invoice, { signal }) {
      signal.throwIfAborted()
      return invoice === "inv-42" ? "challenged" : "paid"
    },
  },
})

try {
  checkout.start()
  checkout.at("idle")?.pay({ invoice: "inv-42" })
  const pending = await f.waitFor(checkout, { tag: "confirming", signal: AbortSignal.timeout(1_000) })
  console.log(pending.invoice) // inv-42
} finally {
  checkout.stop()
}
```

A public event and a task can share a name across different rows (`pay` above; see [`examples/payment.ts`](../examples/payment.ts)). The machine reserves `pay.done`, `pay.fail`, and `deadline.after` for replay and rejects public sends of those tags on live actors.

## Auto-save while the user keeps typing

Re-entering `editing` resets the debounce timer. In `saving`, `f.stay` keeps the active write alive and retains only the latest queued text.

```mermaid
sequenceDiagram
  participant Editor
  participant Drafts as Draft actor
  participant Server
  Editor->>Drafts: edit A
  Note over Drafts: 1.5s quiet
  Drafts->>Server: PUT A
  Editor->>Drafts: edit B, then C (stay)
  alt A saved
    Server-->>Drafts: 200 OK
    Drafts->>Server: PUT C
  else A failed
    Server-->>Drafts: 503 Unavailable
    Drafts-->>Editor: failed (draft C)
    Editor->>Drafts: retry
    Drafts->>Server: PUT C
  end
```

Save both modules together as `auto-save.ts` and `auto-save-http.ts` (`pnpm add valibot`).

```ts
// auto-save.ts
import * as v from "valibot"
import * as f from "@local/fsm"

const fields = v.object({ draft: v.string() })
const draft = f.schema(fields)
const saving = f.schema(v.object({ current: v.string(), queued: v.exactOptional(v.string()) }))
const save = draft.to("saving", ({ draft }) => ({ current: draft }))

export const drafts = f.machine("idle", {
  idle: { edit: "editing" },
  editing: draft({ edit: "editing", debounce: f.after(1_500, save) }),
  saving: saving({
    edit: f.stay(({ current }, { draft }: v.InferInput<typeof fields>) => ({ current, queued: draft })),
    save: f.task({
      onUnsubscribe: "finish",
      done: [
        f.to("saving", ({ queued }) => (queued === undefined ? f.skip : { current: queued })),
        "idle",
      ],
      fail: f.to("failed", ({ current, queued }) => ({ draft: queued ?? current })),
    }),
  }),
  failed: draft({ edit: "editing", retry: save }),
})
```

- Annotating the `f.stay` event parameter with `v.InferInput<typeof fields>` keeps `edit`'s input type aligned with `idle` and `editing`.
- In ordered branch arrays, only `f.skip` advances to the next branch (refusals stop evaluation), and the final branch must decide. Test `queued === undefined` so an empty string `""` still saves.

```ts
// auto-save-http.ts
import type * as f from "@local/fsm"
import type { drafts } from "./auto-save.js"

export function draftWork(id: string): f.TasksOf<typeof drafts> {
  return {
    async save({ current }, { signal }) {
      const response = await fetch(`/api/documents/${encodeURIComponent(id)}/draft`, {
        method: "PUT",
        body: current,
        signal,
      })
      if (!response.ok) throw new Error(`Save failed (HTTP ${response.status})`)
    },
  }
}
```

`fetch` resolves on HTTP errors; throw on `!response.ok` so the task takes its `fail` branch. Run `pnpm run demo` and open `artifacts/autosave.html` to test retries, delays, and cancellation offline.

## Absolute deadlines and debounce

| Timer                  | Fires                                | Resets on `f.stay` when                                                   |
| ---------------------- | ------------------------------------ | ------------------------------------------------------------------------- |
| `f.after(ms, next)`    | After a delay from entry             | When `key` changes or `when` toggles (`f.after(ms, { when, key, next })`) |
| `f.deadline(at, next)` | At timestamp returned by `at(state)` | Returned timestamp changes                                                |
| `f.debounce(ms, next)` | After a quiet period                 | Any accepted public input, even with equal fields                         |

```ts
import * as f from "@local/fsm"
import { simulate } from "@local/fsm/verify"

const quote = f.machine("idle", {
  idle: { open: "editing" },
  editing: f.state<{ expires: number; text: string }>().pick(["expires", "text"])({
    edit: f.stay(({ expires }, { text }: { text: string }) => ({ expires, text })),
    expire: f.deadline(({ expires }) => expires, "closed"),
    submit: f.debounce(300, "sent"),
  }),
  closed: {},
  sent: {},
})
const page = simulate(quote)
page.send({ _tag: "open", expires: 400, text: "A" })
page.advance(250)
page.send({ _tag: "edit", text: "A" })
page.advance(150)
console.log(page.get()._tag) // closed
```

- Delays and timestamps must be finite, nonnegative milliseconds. Actors read `Date.now()` (override via a custom `clock`); `simulate` starts at `0`.
- Work keys validate before commit: an invalid deadline (`RangeError`) or duplicate batch ID (`TypeError`) leaves active work intact.
- Overdue deadlines fire on the next clock turn (`advance(0)`). Private replies do not reset a debounce. Resuming from pause restarts relative timers with their full delay and recalculates remaining time for absolute deadlines.

## Batches and automatic transitions

Use `f.batch` to run one task per distinct ID concurrently (collecting results in selection order) and `f.when` for automatic transitions that settle before publishing a state.

```ts
import * as f from "@local/fsm"
import { simulate } from "@local/fsm/verify"

const build = f.machine("testing", {
  testing: {
    check: f.batch<number>()(["unit", "api"], {
      done: f.to("review", (_, counts) => ({ counts })),
      fail: f.to("failed", (_, { id }) => ({ id })),
    }),
  },
  review: f.state<{ counts: readonly f.Item<string, number>[] }>()({
    pass: f.when(({ counts }) => counts.every((item) => item.value === 0), "passed"),
    retry: "testing",
  }),
  failed: f.state<{ id: string }>()({ retry: "testing" }),
  passed: {},
})
const run = simulate(build)
run.job("check", "api").resolve(0)
run.job("check", "unit").resolve(0)
console.log(run.get()._tag) // passed
```

- Bind `tasks.check` as `(id, { id, signal }) => Promise<number>`. IDs must be distinct strings or safe integers.
- The first rejection aborts siblings and sends `{ id, cause }` to `fail`. Success resolves to `readonly f.Item<K, V>[]` in selection order (`[]` for an empty batch).
- Pass a field name (`f.batch<number>()("ids", ...)`) to read IDs from state; any change in IDs or order replaces the batch. For computed IDs, use the callback form so TypeScript infers the ID type before checking mappers:

```ts
import * as f from "@local/fsm"

type Job = { id: "unit" | "api"; enabled: boolean }
const checks = f.machine("idle", {
  idle: { run: "testing" },
  testing: f.state<{ jobs: readonly Job[] }>().pick(["jobs"])({
    check: f.batch<number>()(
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
import { simulate } from "@local/fsm/verify"

const booking = f.machine("idle", {
  idle: { book: "open" },
  open: f.state<{ room: string; receipt?: string }>().pick(["room", "receipt"])({
    close: "idle",
    reserve: f.resource<string>()({
      input: "room",
      done: f.stay(({ room }, receipt) => ({ room, receipt })),
      fail: "idle",
    }),
  }),
})
const visit = simulate(booking)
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

- Single watches (`f.watch<Value>()({ when?, key?, input?, each | match, fail? })`) receive `(input, { signal, get, push, after, fail })` and return an optional cleanup function.
- Keyed watches (`f.watch<Value>()(keys, { when?, each?, fail? })`) run one subscription per distinct `string`, finite `number`, or `bigint` key, passing `{ id, value }` to `each` and `{ id, cause }` to `fail`. Removing and re-adding a key starts a fresh scope and drops stale messages.
- Share a `f.watch`, `f.task`, or `f.after` across sibling states with [`f.group(rows, common)` or `f.nest`](composition.md#nest-states-and-restore-history).

| Pattern                             | Reference                                                                                                   |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| One-shot request with progress      | [`examples/search.ts`](../examples/search.ts) (`f.task<readonly string[], number>()` with `each`)           |
| Shared media listener across states | [`examples/video.ts`](../examples/video.ts) (`f.watch` declared in `f.group`)                               |
| Subscription per visible item       | [`examples/scoreboards.ts`](../examples/scoreboards.ts) (keyed `f.watch<number>()("games", ...)`)           |
| Queued edits behind an active write | [`examples/documents.ts`](../examples/documents.ts) (conditional `when` on separate `f.after` and `f.task`) |
