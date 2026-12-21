# Await a task

Declare `f.task` on the state that owns the work. [Start the actor](../README.md#run-a-search) or subscribe before sending. Framework hooks manage the subscription.

## Read a task outcome

A bound action from `app.at(tag)`, `view.send`, or `view.actions` starts the transition synchronously. A direct transition to a state that declares tasks returns a promise for their outcomes, keyed by task name. You can ignore the promise when rendering from state is enough.

```ts
import * as f from "@local/fsm"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<{ city: string }>()({
    search: "loading",
    lookup: f.task({ input: "city", done: "ready", fail: "offline" }),
  }),
  ready: f.state<{ place: string }>()({}),
  offline: {},
})

const app = f
  .actor(search, {
    tasks: {
      async lookup(city, { signal }) {
        signal.throwIfAborted()
        return { place: city === "Lyon" ? "Fourvière" : "Eiffel Tower" }
      },
    },
  })
  .start()

try {
  const paris = app.at("idle")!.search({ city: "Paris" })
  const lyon = app.at("loading")!.search({ city: "Lyon" })
  console.log(await paris) // { lookup: { _tag: "cancelled" } }
  console.log(await lyon.lookup) // { _tag: "done", value: { place: "Fourvière" } }
} finally {
  app.stop()
}
```

Re-entering `loading` ends the previous visit, even for the same city. Pass `signal` to your HTTP client to stop the underlying request. The actor drops late replies even if the service ignores cancellation.

## Await a subset of tasks

Destructure **before** awaiting to get promises. Here the directory can display the profile and permissions without waiting for the audit log.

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
const app = f
  .actor(directory, {
    tasks: {
      profile: async (user) => user.toUpperCase(),
      permissions: async (team) => (team === "editors" ? ["read", "write"] : ["read"]),
      audit: () => audit,
    },
  })
  .start()

try {
  const send = app.at("idle")!
  const load = send.load({ user: "Ada", team: "editors" })
  const { profile, permissions } = load
  const [name, access] = await Promise.all([profile, permissions])
  if (name._tag === "done" && access._tag === "done") {
    console.log(name.value, access.value) // ADA ["read", "write"]
  }
  finishAudit()
  const all = await load
  console.log(all.audit._tag) // done
} finally {
  app.stop()
}
```

- For one result, use `await load.profile`. For all results, `await load` returns a record keyed by task name, holding the same outcome objects. Reusing the same send never restarts work.
- `await load` waits for every task the destination declares, so adding a slow task delays it. Use the named promise when the caller depends on that service alone. Reserve `then`, `catch` and `finally` for the promise.
- `f.stay` keeps sibling tasks alive. Here a failure exits `open`, so unfinished siblings resolve as `cancelled`. Completed results are preserved. For a machine that stores both values and refreshes only permissions on team changes, see [the account example](../examples/account.ts).

## Handle interruptions

Task failures and interruptions resolve to tagged values. `Promise.all` therefore gives you each outcome even when a service rejects.

| Task outcome | Meaning                                                                          |
| ------------ | -------------------------------------------------------------------------------- |
| `done`       | `value` is the service result before the destination mapper or schema runs.      |
| `failed`     | `error` is the thrown or rejected value, typed as `unknown`.                     |
| `cancelled`  | The actor cancelled the task on exit, replacement, pause or child completion.    |
| `stale`      | The captured action belonged to an earlier visit.                                |
| `stopped`    | The actor stopped or had no active subscription or `start()` to run the work.    |
| `skipped`    | The task's `when` guard returned a falsy value.                                  |
| `refused`    | The initiating mapper returned `f.refuse(reason)`. The outcome carries `reason`. |

A direct mapper or schema error can throw synchronously. A service can also succeed while its reply transition is refused or fails validation. Use [`f.request`](workflows.md#follow-a-payment-through-confirmation) when you need the state the workflow reaches.

Pure steps, `actor.attempt`, ordinary `f.stay` updates, `f.history` and ordered branch arrays keep their [synchronous results](api.md#diagnose-a-missing-update). A timer or watch alone does not make an action awaitable. If a route can either stay or enter a task state, await the send, then check for the task name: `"save" in result` narrows to the keyed outcomes, and the other branch is the synchronous step with its `_tag`.

## Choose where the result goes

With `f.task({ done: "ready", fail: "offline" })`, TypeScript infers the service result from `ready`.

| Declaration of `ready`                    | Service resolves to | Data stored on success                              |
| ----------------------------------------- | ------------------- | --------------------------------------------------- |
| `ready: {}`                               | `void`              | Only `_tag`                                         |
| `ready: f.state<{ place: string }>()({})` | `{ place: string }` | The result's enumerable fields                      |
| `ready: f.state<number>()({})`            | A number            | `{ _tag: "ready", value: number }`                  |
| `ready: f.schema(validator)({})`          | `void` by default   | The validator's output for the latest source fields |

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
  ready: f.schema(z.strictObject({ reading: z.string().regex(/^\d+$/).transform(Number) }))({}),
  offline: {},
})

const app = f.actor(meter, { tasks: { poll: async () => "42" } }).start()
try {
  const { poll } = await app.at("idle")!.read()
  if (poll._tag === "done") console.log(poll.value) // "42" (string)
  console.log(app.get()) // { reading: 42, _tag: "ready" }
} finally {
  app.stop()
}
```

A thrown service error or rejected promise reaches `fail` as `unknown`. A schema error while applying a successful reply goes to the actor's `onError` and leaves the current state unchanged. If bad data should trigger `fail`, decode it inside the service and throw on invalid input.

## Choose when work restarts

Entering a state starts its eligible tasks. During `f.stay`, a running task keeps its original input until its key changes or its `when` condition becomes false.

A task must declare `input` or `key` when something else can change its state while it runs. Otherwise a reply for Rome could land on a query the user has since changed to Paris. TypeScript rejects the machine with `Declare input or key at loading.lookup. Its state can change while it runs`.

A send follows the task key selected when the transition commits. If a subscriber changes the city from Paris to Lyon before the service starts, the Paris send resolves as `cancelled`. Only the Lyon service runs.

| Task option               | Service input       | Restarts on `f.stay` when                      |
| ------------------------- | ------------------- | ---------------------------------------------- |
| `input: "city"`           | Selected field      | Field changes by `Object.is`                   |
| `key: selector`           | Full state at start | Key changes by `Object.is`                     |
| Both                      | Selected field      | Key changes by `Object.is`                     |
| Neither `input` nor `key` | Full state at entry | Not applicable: no other edge changes the data |

- The rule counts `f.stay` from the row, its group and nested parents, other tasks, timers, watches and children. For a task shared by a group it also counts moves between the group's states. It ignores the task's own replies, states without fields, and `f.batch`, whose services receive only IDs.
- The rule also covers `f.resource` and any single `f.watch` with `each`, `match` or `fail`. A watch that reads the latest state through `get()` can pass `key: () => 0`.
- Pass `when: (state) => boolean` to activate a task (or `f.after`) only while the guard holds. Active work aborts when the guard becomes false. Pass `each` on `f.task<Result, Progress>()` to report intermediate progress through `push(value)` on the service scope before settling.
- Pass `key: () => 0` to keep one request alive across `stay` edits. After settlement, the task stays inactive while its key and eligibility stay the same within the visit.
- Object keys compare by reference after schema parsing (plain data cloned identically by a schema reuses the prior reference on `stay`). Pass an explicit selector such as `key: ({ query }) => query.city` when only a nested field should trigger restarts.

Declare work on a [shared group](composition.md#share-a-child-across-states) if it must survive a switch between sibling states. When a send enters another sibling with the same task key, its promise follows the running task or returns the result it already produced. This also applies when `f.when` redirects the send to a sibling before work starts. The group retains that result until the task key changes, the task becomes ineligible or the group exits. A task local to one state releases its result after delivery.

For a write that should finish after the last subscriber leaves, see [auto-save](timing.md#auto-save-while-the-user-keeps-typing) and [actor ownership](frameworks.md#choose-who-owns-the-work).
