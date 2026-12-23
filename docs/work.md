# Tasks, results, and cancellation

`f.task` is the `@local/fsm` equivalent of XState's `invoke` with `fromPromise`: declare it inside the state that owns the async work, and the [actor](../README.md#run-a-search) (or [framework hook](frameworks.md)) starts it on entry, passes an `AbortSignal`, and cancels it on exit or re-entry.

Unlike XState, every `send` call also returns awaitable promises in `step.tasks`, so a click handler can wait for the exact request it triggered without setting up callbacks or `waitFor`.

## Read a task outcome

A send returns immediately with `status` and `tasks` (one promise per task the event can start). Task promises **never reject**, so you can safely ignore them when rendering from `view.state` is enough.

```ts
import * as f from "@local/fsm"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<{ city: string }>()({
    search: f.to("loading"), // re-enters loading -> aborts the previous lookup
    // Passes data.city to tasks.lookup; infers return type { place: string } from `ready`.
    lookup: f.task({ input: "city", done: "ready", fail: "offline" }),
  }),
  ready: f.state<{ place: string }>()({ search: "loading" }),
  offline: { search: "loading" },
})

const app = f.actor(search, {
  tasks: {
    // Pass `signal` to fetch() or your HTTP client to cancel the underlying network request.
    async lookup(city, { signal }) {
      signal.throwIfAborted()
      return { place: city === "Lyon" ? "Fourvière" : "Eiffel Tower" }
    },
  },
})

try {
  const paris = app.view.send.search({ city: "Paris" })
  const lyon = app.view.send.search({ city: "Lyon" }) // cancels Paris before it resolves
  console.log(paris.status) // accepted
  console.log(await paris.tasks.lookup) // { status: "cancelled" }
  console.log(await lyon.tasks.lookup) // { status: "done", value: { place: "Fourvière" } }
} finally {
  app.stop()
}
```

Re-entering `loading` cancels the previous lookup even for the exact same city. Even if your async function ignores `signal`, the actor drops any late reply from the cancelled visit.

## Refused and stale sends

`step.tasks` exposes the same task names even when the send was refused or came from a stale view. Those promises resolve right away with the same `status` (`"refused"` or `"stale"`), so callers that only care about the final outcome can await in one line without extra branching:

```ts
import * as f from "@local/fsm"

const post = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: f.state<{ title: string }>()({
      submit: f.to("saving", ({ title }) => title || f.refuse("missing title")),
    }),
    saving: f.state<string>()({ save: f.task({ done: "saved", fail: "failed" }) }),
    saved: {},
    failed: {},
  },
)

const app = f.actor(post, { tasks: { save: async () => {} } })
const { view } = app
if (view.is("draft")) {
  // Check step.status immediately to react synchronously (e.g. focus an input).
  const step = view.send.submit()
  console.log(step) // { status: "refused", reason: "missing title" }

  // Or await tasks.save directly — it resolves with the refusal instead of hanging or throwing.
  const save = await view.send.submit().tasks.save
  console.log(save) // { status: "refused", reason: "missing title" }
}
app.stop()
```

To show validation messages on screen, [store the error in state data](../README.md#build-a-form-in-react) rather than reading `step.status`.

## Await a subset of tasks

A state can declare multiple tasks that run in parallel on entry. Destructure `step.tasks` to wait for only the ones you need, or await `step.settled` for all of them:

```ts
import * as f from "@local/fsm"

type Account = { user: string; team: string }
const keepOpen = f.stay((account: Account) => account)

const directory = f.machine("idle", {
  idle: { load: "open" },
  open: f.state<Account>()({
    close: "idle",
    // Explicit f.task<Result>() is needed because `done` is a function (keepOpen), not a bare state name.
    profile: f.task<string>()({
      input: "user",
      done: keepOpen, // f.stay keeps sibling tasks running when profile finishes
      fail: "failed", // exiting `open` cancels any unfinished sibling tasks
    }),
    permissions: f.task<string[]>()({
      input: "team",
      done: keepOpen,
      fail: "failed",
    }),
    audit: f.task({
      input: "user",
      done: keepOpen,
      fail: "failed",
    }),
  }),
  failed: {},
})

let finishAudit!: () => void
const audit = new Promise<void>((resolve) => {
  finishAudit = resolve
})

const app = f.actor(directory, {
  tasks: {
    profile: async (user) => user.toUpperCase(),
    permissions: async (team) => (team === "editors" ? ["read", "write"] : ["read"]),
    audit: () => audit, // slow background task
  },
})

const { view } = app
if (view.state === "idle") {
  const step = view.send.load({ user: "Ada", team: "editors" })
  // Wait for profile and permissions right away while audit is still pending.
  const { profile, permissions } = step.tasks
  const [name, access] = await Promise.all([profile, permissions])
  if (name.status === "done" && access.status === "done") {
    console.log(name.value, access.value) // ADA ["read", "write"]
  }
  finishAudit()
  // step.settled resolves with an object keyed by every task name.
  const all = await step.settled
  console.log(all.audit.status) // done
}
app.stop()
```

- `settled` waits for every task the send can start, so adding a slow task delays `settled` while callers awaiting a single task are unaffected.
- See [`examples/account.ts`](../examples/account.ts) for storing both results in state and reloading only `permissions` when `team` changes.

## Handle interruptions

Every task promise resolves to one of seven outcomes:

| `status`    | Meaning                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------- |
| `done`      | Task resolved. `value` is the raw return value before any `done` transform or schema runs.      |
| `failed`    | Task threw or rejected. `error` is typed as `unknown`.                                          |
| `cancelled` | Actor aborted the task on state exit, re-entry, pause, or child completion.                     |
| `stale`     | Send came from an older `view` whose visit had already ended.                                   |
| `stopped`   | `actor.stop()` was called, or the owning UI component unmounted.                                |
| `skipped`   | The task's `when` guard was false, or the event branched to a state that does not run the task. |
| `refused`   | The event's transition function returned `f.refuse(reason)`. Includes `reason`.                 |

- A task promise waits for the task to actually start. On a `run: "observed"` actor with no subscribers (or a [send made before a React component subscribes](frameworks.md#adapter-lifecycle-notes)), the promise stays pending until a subscriber attaches, another event leaves the state, or `stop()` is called. Without a subscriber, read `step.status` and `actor.get()` instead of awaiting.
- `done` reports what the task function returned — the transition after it can still be refused or fail schema validation. Use [`waitFor`](workflows.md#follow-a-payment-through-confirmation) when you need the state the machine reaches afterward.

### Tasks that might not start

When an event uses an array of branches where only some branches enter the task's state, `step.tasks.<name>` is still present and resolves with `{ status: "skipped" }` if another branch wins:

```ts
import * as f from "@local/fsm"

const editor = f.machine(
  { state: "draft", data: { text: "" } },
  {
    draft: f.state<{ text: string }>()({
      // Only enters `saving` when text is non-empty; otherwise stays in `draft`.
      blur: [f.to("saving", ({ text }) => (text ? text : f.skip)), f.stay((data) => data)],
    }),
    saving: f.state<string>()({ save: f.task({ done: "saved", fail: "saved" }) }),
    saved: {},
  },
)

const app = f.actor(editor, { tasks: { save: async () => {} } })
const { view } = app
// Text is empty, so blur stays in draft and tasks.save resolves as "skipped".
if (view.state === "draft") console.log(await view.send.blur().tasks.save) // { status: "skipped" }
app.stop()
```

`step.tasks` includes every task declared on the event's direct target states (including every state [`history`](composition.md#nest-states-and-restore-history) can restore). A task reached only via a [`when`](workflows.md#skip-a-state-that-has-nothing-to-do) automatic transition is not in `step.tasks` — use [`waitFor`](workflows.md#observe-a-state-reached-elsewhere) for those. Pure steps and `actor.attempt` do not return `tasks`.

## Choose where the result goes

When `done` is a bare state name (`f.task({ done: "ready", fail: "offline" })`), TypeScript infers the task function's return type from `ready`:

| Declaration of `ready`                | Task must return    | Data stored in `ready` on success                 |
| ------------------------------------- | ------------------- | ------------------------------------------------- |
| `ready: {}`                           | `void`              | None                                              |
| `ready: f.state<{ place: string }>()` | `{ place: string }` | The returned object                               |
| `ready: f.state<number>()`            | `number`            | The returned number                               |
| `ready: f.schema(validator)`          | `void` by default   | Validator output for the latest source state data |

When a task's return value chooses between several next states, use `match` instead of `done`:

- For string union results: `match: { paid: "paid", challenged: "confirming" }` (see [workflows](workflows.md#follow-a-payment-through-confirmation)).
- For tagged unions: `by: "type", match: { paid: "idle", redirect: f.to(...) }` (see [`examples/payment.ts`](../examples/payment.ts)). TypeScript requires an arm for every union member.

To validate the **task result** with an `f.schema` state, declare the task's return type (`f.task<string>()`) and map it into the schema state (requires Zod 4, `pnpm add zod@4`):

```ts
import * as f from "@local/fsm"
import { z } from "zod"

const meter = f.machine("idle", {
  idle: { read: "reading" },
  reading: {
    // Explicit <string> because `done` uses f.to(...) instead of a bare state name.
    poll: f.task<string>()({
      done: f.to("ready", (_, reading) => ({ reading })),
      fail: "offline",
    }),
  },
  // Parses `{ reading: "42" }` into `{ reading: 42 }` on entry.
  ready: f.schema(z.strictObject({ reading: z.string().regex(/^\d+$/).transform(Number) })),
  offline: {},
})

const app = f.actor(meter, { tasks: { poll: async () => "42" } })
const { view } = app
if (view.state === "idle") {
  const poll = await view.send.read().tasks.poll
  // poll.value is the raw task return value before ready's schema transform ran.
  if (poll.status === "done") console.log(poll.value) // 42, still a string
}
console.log(app.get()) // { state: "ready", data: { reading: 42 } }
app.stop()
```

If `ready`'s schema rejects the task result, the error goes to `onError` and the actor stays in `reading`. If invalid server payloads should take the `fail` route instead, parse them inside the task function and throw.

## Log failures

A bare `fail: "failed"` transitions to `failed` and discards the thrown error (unless `failed` stores it via `f.to("failed", (_, error) => ...)`). Pass `onError` to `f.actor` to log or report every task failure in one place — even failures handled by a `fail` route:

```ts
import * as f from "@local/fsm"

const report = f.machine("idle", {
  idle: { open: "loading" },
  loading: { load: f.task<string>()({ done: "ready", fail: "failed" }) },
  ready: f.state<string>(),
  failed: { retry: "loading" },
})

const app = f.actor(report, {
  tasks: { load: () => Promise.reject(new Error("offline")) },
  // Fires before the `fail` transition commits. Cancellation never triggers onError.
  onError: (error) => console.log(String(error)), // Error: offline
})

const { view } = app
if (view.is("idle")) await view.send.open().tasks.load
console.log(app.get().state) // failed
app.stop()
```

Keyed watches and batches pass `{ id, cause }` to both `onError` and their `fail` route. Store the error inside state `data` only when the UI displays it.

## Choose when work restarts

Re-entering a state (`f.to("same")`) always restarts every task in it. Updating data with `f.stay(...)` keeps a task running unless its restart key changes:

| Task option               | Passed to task function | Restarts on `f.stay` when                         |
| ------------------------- | ----------------------- | ------------------------------------------------- |
| `input: "city"`           | `data.city`             | `data.city` changes (`Object.is`)                 |
| `key: (data) => ...`      | Entire `data` at start  | Return value of `key(data)` changes (`Object.is`) |
| Both `input` and `key`    | Selected `input` field  | Return value of `key(data)` changes (`Object.is`) |
| Neither `input` nor `key` | Entire `data` at entry  | Allowed only when nothing can `f.stay` the data   |

- `input` picks a property from an object state. For a primitive or array state, use `key: (text) => text` so the task receives the whole value and restarts whenever it changes.
- Pass `key: () => 0` to keep one task running across every `f.stay`.
- Return a primitive from `key` (such as `key: ({ query }) => query.city`) because objects compare by identity (`Object.is`). After an `f.schema` parse, unchanged plain objects keep their original reference.
- Pass `when: (data) => boolean` to run a task (or `f.after`) only while a condition holds; turning `false` aborts it.
- To stream progress updates before a task resolves, declare `f.task<Result, Progress>()` with an `each` route and call `push(value)` from the task's second argument (`{ signal, push }`), as in [`examples/search.ts`](../examples/search.ts).

### Declare `input` or `key` when the data can change

If a state can change its data via `f.stay` while a task is running, omitting both `input` and `key` is a compile error: `Declare input or key at loading.lookup. Its state can change while it runs`. This prevents a response for an older input from landing on newer data by accident.

The check considers every edge that can change the state's data: `f.stay` on the state, its group or parents, sibling task/timer/watch/child replies, and (for group-level tasks) moves between states in the group. It also applies to [`resource`](activities.md#compensating-resource-cleanup) and single [`watch`](activities.md#streams-and-subscriptions) subscriptions (a watch reading latest state via `get()` can pass `key: () => 0`).

### Reuse a running task

Once a task settles, it stays idle until its key or `when` guard changes, or its state exits. Declare a task on a [shared `group`](composition.md#share-a-child-across-states) to keep it running across sibling states.

If a send stays in the state (or moves within the group) with the same key, `step.tasks.<name>` follows that existing task — resolving with its in-flight or already-settled outcome. If a subscriber changes the key before the task starts, the promise resolves as `"cancelled"` and only the new key runs.

For a save that should finish even after the last UI component unmounts, see [auto-save](timing.md#auto-save-while-the-user-keeps-typing) and [actor ownership](frameworks.md#choose-who-owns-the-work).
