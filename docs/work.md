# Await a task

Declare `f.task` on the state that owns the work. An [actor](../README.md#run-a-search) or a [framework hook](frameworks.md) runs it on entry and aborts it on exit.

## Read a task outcome

A send returns a plain step with a `status` and, in `tasks`, one promise for each task the event can start. You can ignore the promises when rendering from state is enough: they never reject, so nothing is left unhandled.

```ts
import * as f from "@local/fsm"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<{ city: string }>()({
    search: f.to("loading"),
    lookup: f.task({ input: "city", done: "ready", fail: "offline" }),
  }),
  ready: f.state<{ place: string }>()({ search: "loading" }),
  offline: { search: "loading" },
})

const app = f.actor(search, {
  tasks: {
    async lookup(city, { signal }) {
      signal.throwIfAborted()
      return { place: city === "Lyon" ? "Fourvière" : "Eiffel Tower" }
    },
  },
})

try {
  const paris = app.view.send.search({ city: "Paris" })
  const lyon = app.view.send.search({ city: "Lyon" })
  console.log(paris.status) // accepted
  console.log(await paris.tasks.lookup) // { status: "cancelled" }
  console.log(await lyon.tasks.lookup) // { status: "done", value: { place: "Fourvière" } }
} finally {
  app.stop()
}
```

Entering `loading` again cancels the previous lookup, even for the same city. Pass `signal` to your HTTP client to stop the underlying request. The actor drops late replies even if the service ignores cancellation.

## Refused and stale sends

`tasks` has the same names whatever the `status`. When the event was refused or the send was stale, each promise resolves with that same status, so a caller that only needs the final result can await it in one line.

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
  const step = view.send.submit()
  console.log(step) // { status: "refused", reason: "missing title" }
  const save = await view.send.submit().tasks.save
  console.log(save) // { status: "refused", reason: "missing title" }
}
app.stop()
```

Read `step.status` to react at once, for example to move focus to a field. To show a message on screen, [keep it in the state](../README.md#build-a-form-in-react) instead.

## Await a subset of tasks

Destructure `tasks` before awaiting. Here the directory can display the profile and permissions without waiting for the audit log.

```ts
import * as f from "@local/fsm"

type Account = { user: string; team: string }
const keepOpen = f.stay((account: Account) => account)
const directory = f.machine("idle", {
  idle: { load: "open" },
  open: f.state<Account>()({
    close: "idle",
    profile: f.task<string>()({
      input: "user",
      done: keepOpen,
      fail: "failed",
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
    audit: () => audit,
  },
})

const { view } = app
if (view.state === "idle") {
  const step = view.send.load({ user: "Ada", team: "editors" })
  const { profile, permissions } = step.tasks
  const [name, access] = await Promise.all([profile, permissions])
  if (name.status === "done" && access.status === "done") {
    console.log(name.value, access.value) // ADA ["read", "write"]
  }
  finishAudit()
  const all = await step.settled
  console.log(all.audit.status) // done
}
app.stop()
```

- `settled` waits for every task the event can start, so adding a slow task to the state delays it. Callers that await one task are unaffected.
- `f.stay` keeps the sibling tasks running. Here a failure exits `open`, so unfinished siblings resolve as `cancelled`.
- [The account example](../examples/account.ts) stores both values and reloads only the permissions when the team changes.

## Handle interruptions

| `status`    | Meaning                                                                                      |
| ----------- | -------------------------------------------------------------------------------------------- |
| `done`      | `value` is the service result before the destination mapper or schema runs.                  |
| `failed`    | `error` is the thrown or rejected value, typed as `unknown`.                                 |
| `cancelled` | The actor cancelled the task on exit, replacement, pause or child completion.                |
| `stale`     | The send came from an old view, whose state was left or entered again.                       |
| `stopped`   | The actor stopped, or the component that owns it unmounted.                                  |
| `skipped`   | The task's `when` guard returned a falsy value, or the event did not enter the task's state. |
| `refused`   | The initiating mapper returned `f.refuse(reason)`. The outcome carries `reason`.             |

A promise waits for its task to start. That matters when nothing subscribes yet: an actor created with `run: "observed"`, or a [send made before a React component subscribes](frameworks.md#adapter-lifecycle-notes). If no subscriber ever arrives, the promise stays pending until another event leaves the state or you call `stop()`. Without a subscriber, read `step.status` and `actor.get()` instead of awaiting the task.

`done` reports the service, not the machine: the reply can still be refused or fail validation. Pass the send to [`waitFor`](workflows.md#follow-a-payment-through-confirmation) when you need the state the workflow reaches.

### Tasks that might not start

An ordered list of branches can enter a state with a task or stay where it is. `tasks.save` is there either way and resolves with `skipped` when the task does not start.

```ts
import * as f from "@local/fsm"

const editor = f.machine(
  { state: "draft", data: { text: "" } },
  {
    draft: f.state<{ text: string }>()({
      blur: [f.to("saving", ({ text }) => (text ? text : f.skip)), f.stay((data) => data)],
    }),
    saving: f.state<string>()({ save: f.task({ done: "saved", fail: "saved" }) }),
    saved: {},
  },
)
const app = f.actor(editor, { tasks: { save: async () => {} } })
const { view } = app
if (view.state === "draft") console.log(await view.send.blur().tasks.save) // { status: "skipped" }
app.stop()
```

`tasks` covers the states the event itself leads to, including every leaf that [`history`](composition.md#nest-states-and-restore-history) can restore. A task that starts only because a [`when`](workflows.md#skip-a-state-that-has-nothing-to-do) rule moved the machine on is not there: use [`waitFor`](workflows.md#observe-a-state-reached-elsewhere). Pure steps and `actor.attempt` have no `tasks`.

## Choose where the result goes

With `f.task({ done: "ready", fail: "offline" })`, TypeScript infers the service result from `ready`.

| Declaration of `ready`                | Service resolves to | Data stored on success                            |
| ------------------------------------- | ------------------- | ------------------------------------------------- |
| `ready: {}`                           | `void`              | None                                              |
| `ready: f.state<{ place: string }>()` | `{ place: string }` | The result, as returned                           |
| `ready: f.state<number>()`            | A number            | The number                                        |
| `ready: f.schema(validator)`          | `void` by default   | The validator's output for the latest source data |

A service whose result decides the next state can use `match` in place of `done`. For string results, name each one: `match: { paid: "paid", challenged: "confirming" }`. For a tagged union, `by` names the field that tells the members apart, as in [`examples/payment.ts`](../examples/payment.ts): `by: "type", match: { paid: "idle", redirect: f.to(...) }`. TypeScript requires an arm for every member.

To validate the **task result** on entry, map it to the schema input. This example uses Zod 4 (`pnpm add zod@4`).

```ts
import * as f from "@local/fsm"
import { z } from "zod"

const meter = f.machine("idle", {
  idle: { read: "reading" },
  reading: {
    poll: f.task<string>()({
      done: f.to("ready", (_, reading) => ({ reading })),
      fail: "offline",
    }),
  },
  ready: f.schema(z.strictObject({ reading: z.string().regex(/^\d+$/).transform(Number) })),
  offline: {},
})

const app = f.actor(meter, { tasks: { poll: async () => "42" } })
const { view } = app
if (view.state === "idle") {
  const poll = await view.send.read().tasks.poll
  if (poll.status === "done") console.log(poll.value) // 42, still a string
}
console.log(app.get()) // { state: "ready", data: { reading: 42 } }
app.stop()
```

A schema error while applying a successful reply goes to the actor's `onError` and leaves the machine in `reading`. If bad data should take the `fail` route, decode it inside the service and throw.

## Log failures

A `fail` route that names a state drops the error unless the state stores it. The actor's `onError` hears every failure, including those that a route handles.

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
  onError: (error) => console.log(String(error)), // Error: offline
})
const { view } = app
if (view.is("idle")) await view.send.open().tasks.load
console.log(app.get().state) // failed
app.stop()
```

Keyed watches and batches pass the same `{ id, cause }` that their `fail` route receives. Store the error in the state only when the screen shows it.

## Choose when work restarts

A task starts on entry, so an event that [re-enters the state](api.md#re-enter-or-stay) always restarts it. During `f.stay` it keeps its original input until its restart key changes.

| Task option               | Service input     | Restarts on `f.stay` when                      |
| ------------------------- | ----------------- | ---------------------------------------------- |
| `input: "city"`           | Selected field    | Field changes by `Object.is`                   |
| `key: selector`           | All data at start | Key changes by `Object.is`                     |
| Both                      | Selected field    | Key changes by `Object.is`                     |
| Neither `input` nor `key` | All data at entry | Not applicable: no other edge changes the data |

- `input` names a field of a record. For a string or a list, pass `key: (text) => text`: the service receives the whole value and the task restarts when it changes.
- Pass `key: () => 0` to keep one request alive across every `stay`.
- A key that returns an object compares by reference. Select a primitive such as `key: ({ query }) => query.city`. After a schema parse, an unchanged plain object keeps its reference.
- Pass `when: (data) => boolean` to run a task or an `f.after` only while the condition holds. It aborts when the condition becomes false.
- Declare `f.task<Result, Progress>()` with an `each` route to report progress: the service calls `push(value)` before it settles, as in [`examples/search.ts`](../examples/search.ts).

### Declare `input` or `key` when the data can change

Without one, a reply for Rome could land on a query the user has since changed to Paris. TypeScript rejects such a machine with `Declare input or key at loading.lookup. Its state can change while it runs`.

The rule counts every other edge that can change the data: `f.stay` in the row, its group and its parents, and the replies of other tasks, timers, watches and children. For a task shared by a group it also counts moves between the group's states. It applies to [`resource`](activities.md#compensating-resource-cleanup) and to any single [`watch`](activities.md#streams-and-subscriptions) with a reply. A watch that reads the latest data through `get()` can pass `key: () => 0`. TypeScript cannot check a table whose types were widened or cast.

### Reuse a running task

After it settles, a task stays inactive until its key or `when` condition changes, or its state exits. Declare work on a [shared group](composition.md#share-a-child-across-states) to keep it across sibling states.

When a send stays in the state or moves within the group and the key is unchanged, its promise follows that task: it resolves with the running task's outcome, or with the result already produced. If a subscriber changes the key before the service starts, the promise resolves as `cancelled` and only the new key runs.

For a write that should finish after the last subscriber leaves, see [auto-save](timing.md#auto-save-while-the-user-keeps-typing) and [actor ownership](frameworks.md#choose-who-owns-the-work).
