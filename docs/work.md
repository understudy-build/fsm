# Tasks, results, and cancellation

An actor starts a state's tasks on entry and aborts them on exit. Use `f.run` when you have the async function and [`f.task`](#read-a-task-outcome) when the caller supplies it. Both [route resolved values and exceptions](#route-expected-failures-with-match) the same way.

## Choose what to await

Send once and keep the step, for example `const step = view.send.load(account)`. Every task promise resolves to an [outcome](#handle-interruptions), including when the task fails.

| What you need                                 | Expression                                                                                                        |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| The immediate decision                        | [`step.status`](api.md#diagnose-a-missing-update)                                                                 |
| One service result                            | [`await step.tasks.profile`](#read-a-task-outcome)                                                                |
| Two results while a third task runs           | [`await Promise.all([step.tasks.profile, step.tasks.permissions])`](#await-a-subset-of-tasks)                     |
| Every task outcome, keyed by name             | `await step.settled`                                                                                              |
| The state this send eventually reaches        | [`waitFor(step, ["ready", "failed", "idle"])`](workflows.md#follow-a-payment-through-confirmation)                |
| The next time any interaction reaches a state | [`waitFor(actor, "ready")`](workflows.md#observe-a-state-reached-elsewhere), which also resolves if already there |

Register `waitFor(step, states)` **before the first await**. Include every way the workflow can end. A task’s `done` outcome means the service resolved. A [schema can still refuse its result](#choose-where-the-result-goes).

## Infer state data from a service

By default, the service receives all the state data, as in [`search("Lyon")`](../README.md#async-tasks-and-cancellation). Use `input` when the service needs one field of a record. The field name comes from `input`, so renaming the function parameter leaves the event unchanged.

```ts
import * as f from "@understudy-build/fsm"

const lookup = async (city: string) => ({ place: city === "Lyon" ? "Fourvière" : "No match" })
const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: {
    // TypeScript combines "city" with the parameter type to infer { city: string }.
    lookup: f.run(lookup, { input: "city", done: "ready", fail: "offline" }),
  },
  ready: {}, // TypeScript infers { place: string } from the result of lookup.
  offline: {},
})

const app = f.actor(search)
const view = app.view
if (view.is("idle")) {
  const step = view.send.search({ city: "Lyon" }) // Requires the whole record.
  const reply = await step.tasks.lookup
  if (reply.status === "done") console.log(reply.value.place) // Fourvière
}
app.stop()
```

To replace the service for one actor, pass `{ tasks: { lookup: anotherLookup } }` to `f.actor`. An override that is `undefined`, such as an optional prop, leaves the default in place. TypeScript checks the override against the same input and result types. Pure steps, inspection and simulation never call either implementation.

### Map a service result

Use `done: "ready"` to store the whole result. To store just the place name, change the lookup above to `done: f.to("ready", (_, result) => result.place)`. TypeScript infers `result` as `{ place: string }` from `lookup`.

When a service takes the whole state, its parameter also types the first argument of both `done` and `fail` mappers. The thrown value stays `unknown`.

```ts
import * as f from "@understudy-build/fsm"

type Order = { id: string; total: number }
const charge = async (order: Order) => ({ receipt: order.id })

const checkout = f.machine("idle", {
  idle: { submit: "paying" }, // TypeScript infers that submit takes an Order.
  paying: {
    charge: f.run(charge, {
      done: "paid",
      // TypeScript infers order as Order and error as unknown.
      fail: f.to("unconfirmed", (order, error) => ({ id: order.id, message: String(error) })),
    }),
  },
  paid: {}, // TypeScript infers { receipt: string } from charge.
  unconfirmed: {}, // TypeScript infers { id: string, message: string } from the mapper.
})

const paying = checkout.next.submit({ id: "42", total: 25 })
const unconfirmed = paying.next["charge.fail"](new Error("Connection lost"))
console.log(unconfirmed.data.id) // 42
```

With `input: "id"`, the service only describes one field. To read the whole order in a mapper or another handler, declare `paying` with `f.on(f.data<Order>, { ... })`.

The service and the mapper can both be inline. TypeScript reads the service first, so the mapper knows its result.

```ts
import * as f from "@understudy-build/fsm"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.on(f.data<string>, {
    lookup: f.run(
      // TypeScript infers city as string from the loading state.
      async (city) => ({ place: city === "Lyon" ? "Fourvière" : "No match" }),
      {
        // TypeScript infers result as { place: string } from the service.
        done: f.to("ready", (_, result) => result.place),
        fail: "idle",
      },
    ),
  }),
  ready: {}, // TypeScript infers string from the mapper.
})

const app = f.actor(search)
const view = app.view
if (view.is("idle")) {
  const reply = await view.send.search("Lyon").tasks.lookup
  if (reply.status === "done") console.log(reply.value) // { place: "Fourvière" }
  console.log(app.get()) // { state: "ready", data: "Fourvière" }
}
app.stop()
```

`done: { to: "ready", map }` runs the same transition. The mapper receives the full state data and the raw service result, even when `input` selects one field for the service. The task promise keeps the raw result.

### Route expected failures with `match`

Return an expected failure as a tagged value when the machine needs to act on it. A lookup can resolve to `missing` even though the service ran successfully. Reserve `fail` for throws and rejected promises, whose errors have type `unknown`.

```ts
import * as f from "@understudy-build/fsm"

type Reply = { kind: "found"; value: number } | { kind: "missing" }

const model = f.machine("idle", {
  idle: { start: "running" },
  running: {
    lookup: f.task(f.data<Reply>, {
      by: "kind",
      match: {
        found: f.to("ready", (_, reply) => reply.value),
        missing: "empty",
      },
      fail: "failed",
    }),
  },
  ready: {},
  empty: {},
  failed: {},
})

const running = model.next.start()
const found = running.next["lookup.done"]({ kind: "found", value: 42 })
const missing = running.next["lookup.done"]({ kind: "missing" })
const failed = running.next["lookup.fail"](new Error("Offline"))

console.log(found.state, found.data) // ready 42
console.log(missing.state, missing.data) // empty { kind: "missing" }
console.log(failed.state) // failed
```

TypeScript checks every tag in `Reply` and narrows each `match` arm. With `f.run`, it infers the union from the service's return type.

Only [pure steps](api.md#test-transitions-without-an-actor) expose these replies through `next`. A live actor delivers them privately. [Await the task](#read-a-task-outcome) to get the original `Reply` with status `done` for either variant, even when a mapper stores just one field.

### Chain two services

When a previous step already supplies data, the next state keeps the entire value. TypeScript checks that the next service can read its selected field. Other ways into the same state must supply the complete record too.

```ts
import * as f from "@understudy-build/fsm"
import { waitFor } from "@understudy-build/fsm/workflow"

const find = async (email: string) => ({ id: 7, email })
const read = async (id: number) => ({ name: id === 7 ? "Ada" : "Guest" })

const directory = f.machine("idle", {
  idle: { open: "finding", resume: "loading" },
  finding: { find: f.run(find, { done: "loading", fail: "idle" }) },
  // TypeScript infers { id: number; email: string } for loading and resume.
  loading: {
    profile: f.run(read, {
      input: "id", // Only the number reaches read.
      // TypeScript infers profile as { name: string } from read.
      done: f.to("ready", (_, profile) => profile.name),
      fail: "idle",
    }),
  },
  ready: {}, // TypeScript infers string from profile.name.
})

const app = f.actor(directory)
const view = app.view
if (view.is("idle")) {
  const step = view.send.open("ada@example.org")
  // Only find starts on this send. Follow both requests with waitFor.
  const result = await waitFor(step, ["ready", "idle"])
  if (result.status === "done" && result.state === "ready") console.log(result.data) // Ada
}
app.stop()

// resume needs the complete record, including email.
const resumed = directory.next.resume({ id: 7, email: "ada@example.org" })
console.log(resumed.data.email) // ada@example.org
```

### Race two lookups

A state that starts two services needs **both inputs**. A state that either service can reach gets a **union of results**. A single parameter such as `string | number` still accepts either type.

```ts
import * as f from "@understudy-build/fsm"

const byId = async (id: number) => ({ id, place: id === 7 ? "Fourvière" : "Unknown" })
const byCity = async (city: string) => ({ city, place: city === "Lyon" ? "Fourvière" : "Unknown" })

const places = f.machine("idle", {
  idle: { search: "loading" },
  loading: {
    local: f.run(byId, { input: "id", done: "ready", fail: "failed" }),
    remote: f.run(byCity, { input: "city", done: "ready", fail: "failed" }),
  },
  // TypeScript infers { id: number; place: string } | { city: string; place: string }.
  ready: {},
  failed: {},
})

// TypeScript infers { id: number } & { city: string } for search.
const loading = places.next.search({ id: 7, city: "Lyon" })
const ready = loading.next["remote.done"]({ city: "Lyon", place: "Fourvière" })
console.log(ready.data.place) // Fourvière
```

Here `next` supplies the winning reply by hand. In a live actor, the first success or failure leaves `loading` and cancels the other lookup. To [wait for both results](#await-a-subset-of-tasks), keep the state active.

### Give an inline handler its data type

A mapper in a plain state reads the data that a service, or the start of the machine, puts there:

```ts
import * as f from "@understudy-build/fsm"

const lookup = async (city: string) => ({ place: city === "Lyon" ? "Fourvière" : "No match" })
const places = f.machine("idle", {
  idle: { search: "loading" },
  loading: { read: f.run(lookup, { done: "ready", fail: "idle" }) },
  ready: {
    // TypeScript infers { place: string } from lookup.
    uppercase: f.stay(({ place }) => ({ place: place.toUpperCase() })),
  },
})

const ready = places.next.search("Lyon").next["read.done"]({ place: "Fourvière" })
console.log(ready.next.uppercase().data) // { place: "FOURVIÈRE" }
```

Declare the state in two cases: its data comes from another mapper, or an inline service or task in the state reads the data. TypeScript types those before it has checked the whole table. The first state of a machine that starts with data needs no declaration in either case. Use `f.returns(fn)` to infer the data from a mapper or service without calling it.

```ts
import * as f from "@understudy-build/fsm"

function begin(_: unknown, city: string) {
  const query = city.trim()
  return query ? { query } : f.refuse("empty")
}
const lookup = async (city: string) => ({ place: city === "Lyon" ? "Fourvière" : "No match" })
const places = f.machine("idle", {
  idle: { search: f.to("loading", begin) },
  loading: f.on(f.returns(begin), {
    // TypeScript infers { query: string }. A refusal never enters loading.
    read: f.run(lookup, { input: "query", done: "ready", fail: "idle" }),
  }),
  ready: f.on(f.returns(lookup), {
    // TypeScript infers { place: string } from the resolved promise.
    uppercase: f.stay(({ place }) => ({ place: place.toUpperCase() })),
  }),
})

const app = f.actor(places)
const view = app.view
if (view.is("idle")) await view.send.search("Lyon").tasks.read
const current = app.view
if (current.is("ready")) current.send.uppercase()
console.log(app.get()) // { state: "ready", data: { place: "FOURVIÈRE" } }
app.stop()
```

- For a synchronous mapper, `f.returns` excludes `f.skip` and `f.refuse` and takes the data from `emit(data, ...outputs)`. For an async service it keeps the whole resolved value, even if that value happens to be a refusal.
- Pass `f.data<T>` without parentheses to fix the type for every entry. With `f.on(f.data<Order>, { ... })`, TypeScript knows the order in every `f.stay` and `f.to` mapper. The [account example](../examples/account.ts) declares `Loading` because it also tracks partial results and whether the request is slow.
- Use [`f.schema`](persistence.md#validate-state-fields) to parse untrusted values.
- If `done: "idle"` sends a result back to the start state, write `idle: f.on(f.discard, { submit: "saving" })` to keep it empty. The caller still gets the result through `step.tasks`.

## Read a task outcome

A send returns immediately with `status` and one promise per task it can start. Task promises **never reject**, so you can ignore them when rendering from `view.state` is enough.

Use `f.task` to require an implementation when the actor starts. Pass `{ tasks: { lookup } }` as the second argument to `f.actor` or `useMachine`. The key `lookup` must match the name in the state.

A direct `done` target tells TypeScript which result the caller must return. If a mapper reads the result or `match` branches on it, supply the type with `f.task(f.data<Result>, options)`.

```ts
import * as f from "@understudy-build/fsm"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.on(f.data<{ city: string }>, {
    search: f.to("loading"), // re-enters loading -> aborts the previous lookup
    // TypeScript infers a string input from city and a { place: string } result from ready.
    lookup: f.task({ input: "city", done: "ready", fail: "offline" }),
  }),
  ready: f.on(f.data<{ place: string }>, { search: "loading" }),
  offline: { search: "loading" },
})

const app = f.actor(search, {
  tasks: {
    // TypeScript infers city as string and signal as AbortSignal.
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
  if (lyon.status === "accepted") {
    const result = await lyon.tasks.lookup
    const label = result.match({
      done: ({ value }) => value.place,
      otherwise: ({ status }) => status, // Inferred as "failed" | "cancelled" | "stopped".
    })
    console.log(label) // Fourvière
  }
} finally {
  app.stop()
}
```

Re-entering `loading` cancels the previous lookup even for the same city. Pass `signal` to `fetch` to abort the network request. The actor drops late replies even if the service ignores the signal.

## Refused and stale sends

Narrowing `step.status` also narrows `step.tasks` and `step.settled`. An accepted send has passed validation. A refused send starts no work and every task promise resolves with the refusal. A queued send can still be refused when it runs.

```ts
import * as f from "@understudy-build/fsm"

const post = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: f.on(f.data<{ title: string }>, {
      submit: f.to("saving", ({ title }) => title || f.refuse("missing title")),
    }),
    // Only the title reaches saving. TypeScript infers string and excludes the refusal.
    saving: { save: f.task({ done: "saved", fail: "failed" }) },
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

  if (step.status === "refused") {
    const save = await step.tasks.save
    // TypeScript knows save is refused, so reason is available immediately.
    console.log(save.reason) // missing title
  }
}
app.stop()
```

You can also await a task directly, as in the [React form](frameworks.md#build-a-form-in-react). The result then includes every possible outcome of the send.

A send from an old view resolves its tasks as `"stale"`. So does a send whose own guard stops the actor, because no work was reserved yet.

## Await a subset of tasks

Use `f.stay` to keep sibling tasks running as results arrive. Here the screen needs a name and permissions before the audit finishes.

```ts
import * as f from "@understudy-build/fsm"

type Account = { user: string; team: string }
const keepOpen = f.stay((account: Account) => account)

const directory = f.machine("idle", {
  idle: { load: "open" },
  open: f.on(f.data<Account>, {
    close: "idle",
    // The mapper keeps the current state, so declare what the service returns.
    profile: f.task(f.data<string>, {
      input: "user",
      done: keepOpen,
      fail: "failed", // Leaving open cancels unfinished siblings.
    }),
    permissions: f.task(f.data<string[]>, {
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
  // Each task keeps its own result type. Neither promise waits for audit.
  const { profile, permissions } = step.tasks
  const [name, access] = await Promise.all([profile, permissions])
  if (name.status === "done" && access.status === "done") {
    // TypeScript narrows name.value to string and access.value to string[].
    console.log(name.value, access.value) // ADA ["read", "write"]
  }
  finishAudit()
  // TypeScript infers the keys profile, permissions and audit for settled.
  const all = await step.settled
  console.log(all.audit.status) // done
}
app.stop()
```

- `settled` waits for every task the send can start, so adding a slow task delays `settled` while callers awaiting a single task are unaffected.
- See [`examples/account.ts`](../examples/account.ts) for storing both results in state and reloading only `permissions` when `team` changes.

## Handle interruptions

Read `result.status` or use [`result.match`](reference/matching.md) on a single task result or any entry in `await step.settled`. TypeScript includes `skipped` for guarded tasks and conditional branches, and `refused` when a transition can refuse the event.

| `status`    | Meaning                                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `done`      | Task resolved. `value` is the raw return value before any `done` transform or schema runs.                                      |
| `failed`    | Task threw or rejected. `error` is typed as `unknown`.                                                                          |
| `cancelled` | Actor aborted the task on state exit, re-entry, pause, or child completion.                                                     |
| `stale`     | Send came from an older `view` whose visit had already ended.                                                                   |
| `stopped`   | `actor.stop()` was called, the owning UI component unmounted, or a parent left the state that owned the child running the task. |
| `skipped`   | The task's `when` guard was false, or the event branched to a state that does not run the task.                                 |
| `refused`   | A mapper, schema or sibling region refused the event. Includes `reason`.                                                        |
| `ignored`   | No parallel region could handle the event in its current state.                                                                 |

- A task promise waits for the task to actually start. On a `run: "observed"` actor with no subscribers (or a [send made before a React component subscribes](frameworks.md#adapter-lifecycle-notes)), the promise stays pending until a subscriber attaches, another event leaves the state, or `stop()` is called. Without a subscriber, read `step.status` and `actor.get()` instead of awaiting.
- `done` reports what the task function returned — the next transition can still be refused by a mapper or schema. Use [`waitFor`](workflows.md#follow-a-payment-through-confirmation) when you need the state the machine reaches afterward.

### Tasks that might not start

When only some branches start a task, callers can still await it. If another branch wins, the promise resolves with `{ status: "skipped" }`.

```ts
import * as f from "@understudy-build/fsm"

const editor = f.machine(
  { state: "draft", data: { text: "" } },
  {
    draft: f.on(f.data<{ text: string }>, {
      // Only enters `saving` when text is non-empty; otherwise stays in `draft`.
      blur: [f.to("saving", ({ text }) => (text ? text : f.skip)), f.stay((data) => data)],
    }),
    // The mapper supplies a string. The f.skip branch contributes no data.
    saving: { save: f.task({ done: "saved", fail: "saved" }) },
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

With `f.run` or `f.task(f.data<Result>, options)`, `ready: {}` stores the supplied result. With `f.task({ done: "ready", fail: "offline" })`, TypeScript looks at the destination to infer the result. The table assumes no other transition supplies data to `ready`.

| Declaration of `ready`             | Task must return    | Data stored in `ready` on success |
| ---------------------------------- | ------------------- | --------------------------------- |
| `ready: {}`                        | `void`              | None                              |
| `ready: f.data<{ place: string }>` | `{ place: string }` | The returned object               |
| `ready: f.data<number>`            | `number`            | The returned number               |
| `ready: f.schema(validator)`       | Validator input     | Parsed task result                |

Use `match` when the result chooses the next state.

- A [string label](workflows.md#follow-a-payment-through-confirmation) selects a state. A plain destination stays empty unless a mapper supplies data.
- For a [tagged union](#route-expected-failures-with-match), `by` names the field to match. A bare target stores the whole variant, as in [payment.ts](../examples/payment.ts).

Use a schema when the service returns a different type from the one the screen needs.

```ts
import * as f from "@understudy-build/fsm"
import { z } from "zod"

const meter = f.machine("idle", {
  idle: { read: "reading" },
  reading: {
    poll: f.task({ done: "ready", fail: "offline" }), // The schema input requires a string.
  },
  ready: f.schema(z.string().regex(/^\d+$/).transform(Number)),
  offline: {},
})

const app = f.actor(meter, { tasks: { poll: async () => "42" } })
const { view } = app
if (view.state === "idle") {
  const poll = await view.send.read().tasks.poll
  // TypeScript infers string for poll.value and number for the data in ready.
  if (poll.status === "done") console.log(poll.value) // 42, still a string
}
console.log(app.get()) // { state: "ready", data: 42 }
app.stop()
```

If the schema for `ready` rejects the reply, the actor stays in `reading` and reports `f.ValidationError` to `onError`. The task promise still resolves with `status: "done"` and the raw result. If invalid server payloads should take the `fail` route instead, parse them inside the task function and throw.

## Log failures

A bare `fail: "failed"` selects a plain state without storing the thrown value. Declare `failed: f.data<unknown>` to keep it, use a schema to decode it or map the error to the fields your screen needs. Pass `onError` to log failures even when a `fail` route handles them.

```ts
import * as f from "@understudy-build/fsm"

const report = f.machine("idle", {
  idle: { open: "loading" },
  loading: { load: f.task(f.data<string>, { done: "ready", fail: "failed" }) },
  ready: {}, // The declared task result gives ready its string data.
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

Re-entering a state restarts its work. Use `f.stay()` and a restart key to keep a request alive across edits that leave the key unchanged.

```ts
import * as f from "@understudy-build/fsm"

const suggest = async (query: string) => [query.trim().toUpperCase()]
const hints = f.machine("idle", {
  idle: { type: "searching" },
  searching: {
    type: f.stay(),
    lookup: f.run(suggest, {
      // TypeScript infers query as string in both callbacks.
      when: (query) => query.trim().length >= 2,
      key: (query) => query.trim(),
      done: "ready",
      fail: "idle",
    }),
  },
  ready: { type: "searching" }, // Inferred data is string[].
})

const app = f.actor(hints)
// The guard adds "skipped" to the possible task outcomes.
console.log(await app.view.send.type("L").tasks.lookup) // { status: "skipped" }
console.log(await app.view.send.type("Ly").tasks.lookup) // { status: "done", value: ["LY"] }
app.stop()
```

| Task option               | Passed to task function | Restarts on `f.stay` when                       |
| ------------------------- | ----------------------- | ----------------------------------------------- |
| `input: "city"`           | `data.city`             | `data.city` changes                             |
| `key: (data) => ...`      | Entire `data` at start  | Return value of `key(data)` changes             |
| Both `input` and `key`    | Selected `input` field  | Return value of `key(data)` changes             |
| Neither `input` nor `key` | Entire `data` at entry  | Allowed only when nothing can `f.stay` the data |

- `input` picks a property from an object state. For a primitive or array state, use `key: (text) => text` so the task receives the whole value and restarts whenever it changes.
- Pass `key: () => 0` to keep one task running across every `f.stay`.
- Values compare like the keys of a `Map`: `0` equals `-0`, and `NaN` equals itself. Return a primitive from `key` (such as `key: ({ query }) => query.city`), because objects compare by identity. After an `f.schema` parse, unchanged plain objects keep their original reference.
- Pass `when: (data) => boolean` to run a task (or `f.after`) only while a condition holds; turning `false` aborts it.
- To stream progress updates before a task resolves, declare `f.task({ result: f.data<Result>, progress: f.data<Progress> }, { ... })` with an `each` route and call `push(value)` from the task's second argument (`{ signal, push }`), as in [`examples/search.ts`](../examples/search.ts).
- The second argument also holds `runId`, a unique string for this run. Send it as an idempotency key: a run that [continues after a restart](persistence.md#continue-running-work-after-a-restart) keeps its ID.

### Declare `input` or `key` when the data can change

If a state can change its data via `f.stay` while a task is running, omitting both `input` and `key` is a compile error: `Declare input or key at loading.lookup. Its state can change while it runs`. This prevents a response for an older input from landing on newer data by accident.

The check considers every edge that can change the state's data: `f.stay` on the state, its group or parents, sibling task/timer/watch/child replies, and (for group-level tasks) moves between states in the group. It also applies to [`resource`](activities.md#compensating-resource-cleanup) and single [`watch`](activities.md#streams-and-subscriptions) subscriptions (a watch reading latest state via `get()` can pass `key: () => 0`).

### Reuse a running task

Once a task settles, it stays idle until its key or `when` guard changes, or its state exits. Declare a task on a [shared `group`](composition.md#share-a-child-across-states) to keep it running across sibling states.

If a send stays in the state (or moves within the group) with the same key, `step.tasks.<name>` follows that existing task — resolving with its in-flight or already-settled outcome. If a subscriber changes the key before the task starts, the promise resolves as `"cancelled"` and only the new key runs.

For a save that should finish even after the last UI component unmounts, see [auto-save](timing.md#auto-save-while-the-user-keeps-typing) and [actor ownership](frameworks.md#choose-who-owns-the-work).
