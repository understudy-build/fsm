# Core API

A machine defines which events each state accepts. An [actor](../README.md#run-a-search) holds the current state and runs its [tasks](work.md). Read `actor.view` for the state name, its data and the events you can send now.

| To                                | Use                                                                                                                                                                          |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Declare a machine and its states  | `f.machine`, `f.on`, `f.data<T>`, [`f.returns`, `f.discard`](work.md#infer-state-data-from-a-service), [`f.schema`](persistence.md#validate-state-fields) for untrusted data |
| Transition on an event            | A state name, `f.to`, [`f.stay`](#re-enter-or-stay)                                                                                                                          |
| Reject an event or chain branches | [`f.refuse`](#edit-data-and-refuse-events), or [`f.skip`](#try-branches-in-order) to try the next branch                                                                     |
| Run async work or timers on entry | [`f.run`, `f.task`, `f.after`](#start-work-on-entry)                                                                                                                         |
| Run the machine                   | `f.actor`                                                                                                                                                                    |
| Catch runtime errors              | [`onError`, `f.ValidationError`, `f.FeedbackLoop`](#diagnose-a-missing-update)                                                                                               |

## Edit data and refuse events

Use `f.stay()` to replace the current data with the event payload. Use a mapper when the next value depends on the current state or the event might be refused.

```ts
import * as f from "@understudy-build/fsm"

const review = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: f.on(f.data<{ title: string }>, {
      edit: f.stay(), // TypeScript infers { title: string } for edit from draft.
      submit: f.to("pending", (draft) => {
        const title = draft.title.trim()
        if (!title) return f.refuse("missing title")
        return { title }
      }),
    }),
    // The refusal adds no data. TypeScript infers { readonly title: string }.
    pending: {},
  },
)

const post = f.actor(review) // starts running immediately (no .start())
const { view } = post
if (view.is("draft")) {
  // view.accepts checks whether this state lists the event (fast, does not run guards).
  console.log(view.accepts("submit")) // true, a draft accepts submit
  // actor.can also runs the transition function and any schema (like XState state.can).
  console.log(post.can("submit")) // false, the title is empty

  // TypeScript preserves the literal "missing title" as the refusal reason.
  console.log(view.send.submit()) // { status: "refused", reason: "missing title" }
}
post.view.send.edit?.({ title: "Field notes" })
console.log(post.view.send.submit?.().status) // accepted
```

- A refusal keeps existing `view.send` handles valid. Subscribers receive no update.
- Use `view.accepts` to decide whether to show a control, and `actor.can` to decide whether to enable it. Because `can` runs your transition function and destination schema, keep both pure.
- Mappers replace the whole value. Return a new object with every field you want to keep. Return `undefined` to enter a state without data.

## Try branches in order

An array of transitions works like XState's guarded transition array: branches run top to bottom. Return `f.skip` to fall through to the next branch. Returning `f.refuse(reason)` stops immediately instead of falling through, and the last branch must decide.

```ts
import * as f from "@understudy-build/fsm"

const login = f.machine(
  { state: "password", data: { attempts: 0 } },
  {
    password: f.on(f.data<{ attempts: number }>, {
      reject: [
        // Return undefined to enter locked without data.
        f.to("locked", ({ attempts }) => (attempts < 2 ? f.skip : undefined)),
        f.stay(({ attempts }) => ({ attempts: attempts + 1 })),
      ],
    }),
    locked: {},
  },
)

const app = f.actor(login)
app.view.send.reject?.()
app.view.send.reject?.()
console.log(app.get()) // { state: "password", data: { attempts: 2 } }
app.view.send.reject?.()
console.log(app.get()) // { state: "locked" }
```

## Reject stale clicks

Each time a machine enters a state (a **visit**), `actor.view` gets fresh `send` methods tied to that visit. Once the state is left or re-entered, calling an older `view.send` returns `{ status: "stale" }` and changes nothing — even if the actor moved to another visit of the same state name.

```ts
import * as f from "@understudy-build/fsm"

const gallery = f.machine("grid", {
  grid: { open: "preview" },
  preview: f.on(f.data<{ file: string }>, {
    open: f.to("preview"), // re-enters preview -> invalidates previous views
    close: "grid",
  }),
})

const viewer = f.actor(gallery)
viewer.view.send.open({ file: "pier.jpg" })

// Imagine a button callback captured while viewing pier.jpg.
const pier = viewer.view
pier.send.open({ file: "beach.jpg" })

// The old button's close() is rejected instead of closing beach.jpg.
console.log(pier.send.close?.()) // { status: "stale" }
console.log(viewer.get()) // { state: "preview", data: { file: "beach.jpg" } }

// Reading viewer.view again gets the current visit's send methods.
viewer.view.send.close?.()
console.log(viewer.get()) // { state: "grid" }
```

External messages from a WebSocket or queue do not belong to a UI view. Deliver them to whichever state is currently active with `actor.attempt("open", { file })` — or `actor.attempt(message)` when the event object is built dynamically (the equivalent of XState's `actor.send`).

## Re-enter or stay

When an event keeps the same state name, you must explicitly choose whether to update in place or restart the state:

- **`f.stay(...)`** updates `data` and keeps running tasks, timers, and `view.send` handles alive (like an XState internal/targetless `assign`).
- **`f.to("editing")`** exits and re-enters `editing`, restarting its tasks and timers and invalidating older `view.send` handles (like XState `reenter: true`).

Writing a bare `"editing"` inside `editing` is a compile error because it is easy to confuse the two.

```ts
import * as f from "@understudy-build/fsm"

const note = f.machine(
  { state: "editing", data: { text: "" } },
  {
    editing: f.on(f.data<{ text: string }>, {
      replace: f.to("editing"), // restarts the 60s lock timer and invalidates old views
      append: f.stay(({ text }, more: string) => ({ text: text + more })), // keeps timer + view alive
      lock: f.after(60_000, "locked"),
    }),
    locked: {},
  },
)

const app = f.actor(note)
const { view } = app
if (view.is("editing")) {
  view.send.append("Pier")
  // Same view still works after f.stay.
  console.log(view.send.append(" at dusk").status) // accepted
  // f.to("editing") starts a new visit.
  view.send.replace({ text: "Beach" })
  console.log(view.send.append(" at noon")) // { status: "stale" }
}
console.log(app.get()) // { state: "editing", data: { text: "Beach" } }
app.stop()
```

| What happens to                   | Re-enter (`f.to("editing")`)                              | `f.stay`                                                                                                                                                                  |
| --------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Event payload type                | Target state's data, or the function's 2nd parameter      | Current state's data, or the function's 2nd parameter                                                                                                                     |
| Previously captured `view.send`   | Returns `{ status: "stale" }`                             | Keeps working                                                                                                                                                             |
| Tasks, timers, watches, children  | Restart; in-flight task promises resolve as `"cancelled"` | Continue, unless [their `input` or `key` changes](work.md#choose-when-work-restarts). Any accepted event resets a [`debounce`](timing.md#absolute-deadlines-and-debounce) |
| Work declared on a shared `group` | Continues, unless its key changes                         | Continues, unless its key changes                                                                                                                                         |
| `step.kind`                       | `"enter"`                                                 | `"stay"`                                                                                                                                                                  |

Default to `f.stay` unless work should restart (as in [a debounced edit](timing.md#auto-save-while-the-user-keeps-typing)). Shared events on a [`group`](composition.md#share-a-child-across-states) allow bare member names because they usually fire from sibling states.

## Start work on entry

Pass an async function to `f.run`. By default it receives the state's data. Set `input` to select one field. Leaving or re-entering the state aborts the task's signal and clears its timer.

```ts
import * as f from "@understudy-build/fsm"

async function fetchReport(id: string, { signal }: f.TaskScope) {
  signal.throwIfAborted()
  if (id !== "may") throw new Error("No such report")
  return { rows: 31 }
}

const report = f.machine("idle", {
  idle: { open: "loading" }, // TypeScript infers { id: string } for open.
  loading: {
    cancel: "idle",
    fetch: f.run(fetchReport, {
      input: "id",
      done: "ready",
      // A rejection is unknown. The mapper turns it into a string for the screen.
      fail: f.to("failed", (_, error) => ({ message: String(error) })),
    }),
    timeout: f.after(
      5_000,
      f.to("failed", () => ({ message: "Timed out" })),
    ),
  },
  ready: { close: "idle" }, // TypeScript infers { rows: number } from fetchReport.
  failed: { retry: "loading" }, // Both mappers supply message. A retry needs { id: string }.
})

const app = f.actor(report)
await app.view.send.open?.({ id: "may" }).tasks.fetch
console.log(app.get()) // { state: "ready", data: { rows: 31 } }

app.view.send.close?.()
await app.view.send.open?.({ id: "june" }).tasks.fetch
console.log(app.get()) // { state: "failed", data: { message: "Error: No such report" } }
app.stop()
```

- A caller can override `fetch` with `f.actor(report, { tasks: { fetch: anotherFetch } })`. Use [`f.task`](work.md#read-a-task-outcome) to require an implementation from every caller.
- `done` and `fail` accept a state name, `f.to`, `f.stay` or an array of branches. For `f.run`, use [`done: { to, map }`](work.md#map-a-service-result) to infer the result when both the service and mapper are inline.
- If an `f.stay` can update data while a task runs, TypeScript requires `input` or `key` on the task so you decide [when it restarts](work.md#choose-when-work-restarts).
- Task and timer replies are private: callers cannot forge them through `view.send`.

## Narrow a live view

A `view` is a discriminated union keyed by `state`. Narrow it with `view.state === ...`, `view.is(...)`, or `view.match(...)`:

```ts
import * as f from "@understudy-build/fsm"

const upload = f.machine("idle", {
  idle: { start: "uploading" },
  uploading: f.on(f.data<{ file: string }>, { cancel: "idle", fail: "failed" }),
  failed: { start: "uploading" },
})

const app = f.actor(upload)
app.view.send.start?.({ file: "pier.jpg" })

const { view } = app
// view.is narrows view.data and view.send (same as `if (view.state === "uploading")`).
if (view.is("uploading")) console.log(view.data.file) // pier.jpg

// Include `otherwise` when you only want to handle a subset of states.
// Without `otherwise`, TypeScript requires an arm for every state.
const label = view.match({
  uploading: ({ data }) => `Uploading ${data.file}`,
  otherwise: ({ state }) => state, // TypeScript infers "idle" | "failed".
})
console.log(label) // Uploading pier.jpg
```

`match` takes one object. It returns the selected handler's value, even when that value is `undefined`. TypeScript infers the union of the handlers' return types.

`otherwise` is reserved for the fallback. A state named `"otherwise"` shares that handler with every omitted state. Check `rest.state` inside the fallback if you need to distinguish it. Omitting `otherwise` makes a new state a compile error until you add its handler.

On an unnarrowed `view`, events valid in only some states are typed as optional (`view.send.cancel?.()`), so a shared toolbar can write `disabled={!view.send.cancel}` without checking every state name.

- Read `actor.view` again after each transition, or let a [framework hook](frameworks.md) re-render with the new view. Outside a framework, subscribe with `actor.subscribe(listener)`.
- `view.is` and `view.accepts` narrow only for a literal name; passing a union variable returns a plain boolean.
- `view.is` also accepts a [group](composition.md#share-a-child-across-states) (`view.is(editor.groups.open)`). Use `view.hasChild("approval")` before reading a [conditional child](composition.md#conditional-and-keyed-children).

## Choose what enters state

A direct transition such as `open: "draft"` takes its payload type from the destination. TypeScript resolves the destination in this order.

1. An explicit `f.data<T>`, `f.returns(fn)` or `f.schema(validator)` fixes the type. A schema accepts its input type and stores its parsed output. Use `f.discard` to keep the state empty.
2. Otherwise, TypeScript combines incoming values from mappers, successful tasks, watches and child completions into a union. With `emit`, only the first argument becomes data. Neither `f.skip` nor `f.refuse` contributes a value.
3. Without incoming values, the state must satisfy [all its `f.run` parameters](work.md#race-two-lookups). If nothing requires data, the event takes no argument.

A timer carries no payload. A bare failure or string `match` label selects a state without supplying data unless the destination declares it. Use `f.to("ready", data => data)` to carry existing state data forward.

```ts
import * as f from "@understudy-build/fsm"

type Article = { title: string }
const editor = f.machine("idle", {
  idle: {
    open: "draft", // Requires exactly the fields stored in draft.
    copy: f.to("draft", (_, { title }: Article) => ({ title })),
  },
  draft: {}, // TypeScript infers the title field from copy, so open requires it too.
})

const article = { title: "Field notes", revision: 3 }
console.log(editor.next.copy(article).data) // { title: "Field notes" }
// @ts-expect-error Unknown field 'revision'
editor.next.open(article)
```

- This excess-field check applies to every direct transition: `send`, `attempt`, `can`, `step`, initial data, and tasks whose `done` is a bare state name.
- On an actor, `attempt` and `can` check an event against every state that accepts it directly, because the active state is unknown at compile time.
- Types with methods (classes, `ReadonlyMap`) allow subtypes, and `any` is unchecked. Inside a [generic function](#reuse-a-machine-for-any-type), an open `T extends Article` is not excess-checked because `T`'s fields are unknown.
- For untrusted input (forms, API responses, `JSON.parse`), declare the state with [`f.schema(validator)`](persistence.md#validate-state-fields) so your validator parses and strips or rejects unknown keys at runtime.

### Reach every state

A state that no path from `initial` can reach fails to compile (`No event leads to 'imported'`), catching typos and leftover states early. Two isolated states that only point to each other fail too.

If an actor can start in a state no event enters (for example, restoring an old snapshot or file import via `{ initial }`), declare it in `starts`:

```ts
import * as f from "@understudy-build/fsm"

const quote = f.machine({
  initial: "draft",
  starts: ["imported"], // allows f.actor(quote, { initial: "imported" }) without a compile error
  states: {
    draft: { send: "sent" },
    imported: { approve: "sent" },
    sent: {},
  },
})

const app = f.actor(quote, { initial: "imported" })
console.log(app.view.send.approve?.().status) // accepted
app.stop()
```

`starts` is compile-time only; [`check.analyze`](testing.md#verify-reachability-and-invariants) still reports those states as `unreachable` from `initial`.

## Store any type of data

A state's `data` can be any JavaScript value: a plain object, primitive, array, `Date`, `Map`, or class instance. The library stores it by reference without cloning or freezing it.

A terminal state such as `ready: {}` can still hold an inferred result. For an initial state with data, pass `{ state, data }` to `f.machine` or to the `initial` option of `f.actor`.

```ts
import * as f from "@understudy-build/fsm"

const split = async (text: string) => text.split(" ")
const words = f.machine("idle", {
  idle: { search: "loading" },
  loading: { lookup: f.run(split, { done: "ready", fail: "idle" }) },
  // Give the inline add handler a readonly list to update.
  ready: f.on(f.data<readonly string[]>, {
    add: f.stay((words, word: string) => [...words, word]),
  }),
})

const app = f.actor(words)
await app.view.send.search?.("Pont Neuf").tasks.lookup
app.view.send.add?.("Paris")
console.log(app.get()) // { state: "ready", data: ["Pont", "Neuf", "Paris"] }
app.stop()
```

- Declare arrays `readonly` when updating them immutably (`[...words, word]`); a mutable `string[]` rejects readonly results.
- A service result typed `any` gives a plain destination `unknown` data. [Parse untrusted values with a schema](persistence.md#validate-state-fields) before reading their fields.

## Diagnose a missing update

In development, [`explain(view.send.save())`](inspection.md#follow-one-send) from `@understudy-build/fsm/inspect` tells you in plain English why a click did nothing, and `explain(app)` explains what an actor is waiting for. In code, inspect `step.status`:

| `step.status` | Cause                                                                                        |
| ------------- | -------------------------------------------------------------------------------------------- |
| `accepted`    | Transition committed. Step holds the new `state`, `data`, `kind`, and `outputs`.             |
| `ignored`     | Current state does not list that event.                                                      |
| `refused`     | A mapper returned `f.refuse(reason)` or a destination schema rejected the input.             |
| `stale`       | The `view` came from an older visit (the state was left or re-entered, or the child closed). |
| `queued`      | Sent synchronously while another transition was already running (re-entrant send).           |

Use [`step.match`](../README.md#validate-state-with-standard-schema) on the return value of `view.send` for the immediate status. An accepted step has both a `status` and a `state`. Its handler is `accepted` and receives the original step, so you can pass it to [`waitFor`](workflows.md#follow-a-payment-through-confirmation).

Use [`result.match`](../README.md#build-a-form-in-react) on an awaited task for its [outcome](work.md#handle-interruptions). Both matchers require every possible status unless you include `otherwise`. Results from pure transitions, `actor.attempt` and `waitFor` are plain data.

- Queued sends run in order against whichever state is active when their turn comes. A queued send or task reply from a visit that has since ended is dropped. For a queued send, [task promises](work.md#handle-interruptions) and [`waitFor`](workflows.md#follow-a-payment-through-confirmation) carry the eventual refusal.
- A [schema refusal](persistence.md#validate-state-fields) carries `{ type: "invalid", state, issues }`. For a specific `view.send` or `machine.next` method, TypeScript includes only the schemas that event can reach. If the mapper can also refuse, TypeScript includes its reasons in the union.
- If a schema refuses a task, watch, timer or child reply, the actor reports `f.ValidationError` to `onError` when provided. A [completed task](work.md#choose-where-the-result-goes) still returns its raw result.
- Exceptions thrown by a mapper or validator during a direct send reach the caller synchronously and leave the state unchanged.
- Exceptions in queued events, tasks, observers, or `onOutput` go to `onError` (if omitted, or if `onError` throws, the actor rethrows in a microtask and keeps running).
- Failed tasks, watches, batches, and resources take their `fail` route AND report to `onError` before transitioning. Without `onError` they stay silent because the machine handled the failure. Cancellation is not an error.
- An infinite synchronous send loop (e.g. a subscriber sending events back to the actor) throws `f.FeedbackLoop` after `maxSteps` steps (default `10_000`).

## Test transitions without an actor

A machine is also a pure transition function — no actor, timers, or tasks are started:

- `machine.next` chains a known valid path (invalid events fail to compile).
- `machine.step(state, event)` takes a single valid event from a known state (invalid events fail to compile).
- `machine.attempt(state, event)` tries any event and returns `{ status: "ignored" }` if the state does not list it.

```ts
import * as f from "@understudy-build/fsm"

const door = f.machine("locked", {
  locked: { unlock: "closed" },
  closed: { open: "open", lock: "locked" },
  open: { close: "closed" },
})

const opened = door.next.unlock().next.open()
const closed = door.step(opened, "close")
console.log(closed.state) // closed
console.log(door.attempt(opened, "unlock")) // { status: "ignored" }
```

An accepted step has the same `{ state, data }` shape as a snapshot (plus `status`, `kind`, and `outputs`), so you can pass it directly into the next `step` or `attempt`. Events with payloads pass `{ type: "open", data: { file } }` — the same shape used by `replay`, `verify`, and recorded traces.

## Reuse a machine for any type

The [picker](../examples/picker.ts) uses one type parameter for the items returned by a search and the item a user can pick.

```ts
import * as f from "@understudy-build/fsm"

function createPicker<Item>(search: (query: string) => Promise<Item[]>) {
  const picker = f.machine("closed", {
    closed: { type: "searching" }, // TypeScript infers a string argument from search.
    searching: {
      type: f.to("searching"),
      search: f.run(search, { done: "open", fail: "failed" }),
    },
    open: { type: "searching", pick: "picked" }, // TypeScript infers Item[] for open.
    // The user supplies one item. Declaring it here also types pick(item).
    picked: f.on(f.data<Item>, { type: "searching" }),
    failed: { type: "searching" },
  })
  return f.actor(picker)
}

// TypeScript infers Item as { title: string; year: number }.
const books = createPicker(async (query: string) => [{ title: query, year: 1998 }])
await books.view.send.type("Paris").tasks.search

const found = books.view
if (found.is("open") && found.data[0]) found.send.pick(found.data[0])
const chosen = books.view
if (chosen.is("picked")) console.log(chosen.data.year) // 1998
books.stop()
```

TypeScript checks the machine once while `T` is still generic (catching typos, missing tasks, and type mismatches immediately). Generic caveats:

- Records containing `T` (like `{ value: T }`) still get excess-property checks; a bare `T` only checks assignability.
- A state or event typed `T` always requires an argument inside the generic function (pass `undefined` if `T` can be `undefined`); callers instantiating `T = void` can omit it.
- Helpers that inspect literal keys or union tags (`match` on a task result, or string field names on `batch`, keyed `watch`, or keyed `child`) reject an open `T`. Use `done` and selector functions (`batch<Row>()(({ ids }) => ids, routes)`) instead. Task `input` accepts any field of `T`'s constraint.
- `f.TaskScope<P>` omits `push` while `P` is generic. Declare the task inline or type the scope parameter as `{ push: (value: P) => void }`.

## Derive types from a machine

`M` is `typeof myMachine` (for example `f.TaskOf<typeof drafts, "save">`), and `K` is a state or group name:

| Type                             | Resolves to                                                                                                                             |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `f.StateOf<M>`                   | Union of all `{ state, data }` snapshots.                                                                                               |
| `f.EventOf<M>`                   | Union of all `{ type, data }` events. `f.EventOf<typeof actor>` excludes `internal` events.                                             |
| `f.DataOf<M, K>`                 | Stored `data` of state `K` (or union of member states for a group).                                                                     |
| `f.InputOf<M, K>`                | Entry payload before any `f.schema` transform (`nest` uses its initial state; `group` uses any member).                                 |
| `f.Invalid<K>`                   | Schema refusal reason with `type: "invalid"`, destination `state: K` and `issues: readonly f.Issue[]`.                                  |
| `f.ReasonOf<M>`                  | Union of domain refusals and schema validation reasons.                                                                                 |
| `f.ViewOf<M, K>`                 | Live view type (omit `K` for all states).                                                                                               |
| `f.ActorOf<M>`                   | Actor type returned by `f.actor(machine, ...)`.                                                                                         |
| `f.TasksOf<M>`, `f.TaskOf<M, N>` | Object of all task functions, or one task by name. A [`resource`](activities.md#compensating-resource-cleanup) adds `"<name>.release"`. |

Subpath helper types:

| Type                                                                       | Import from                        | Resolves to                                                      |
| -------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------- |
| [`OutputOf<M>`](workflows.md#report-a-transition-without-a-caller)         | `@understudy-build/fsm/workflow`   | Union of `emit(...)` outputs.                                    |
| [`WatchesOf<M>`, `WatchOf<M, N>`](activities.md#streams-and-subscriptions) | `@understudy-build/fsm/activities` | All watch runners, or one by name.                               |
| [`ChildOf<M>`](composition.md#share-a-child-across-states)                 | `@understudy-build/fsm/compose`    | Child actor handle (same as an actor, without `stop`).           |
| [`TreeOf<M>`](composition.md#step-a-child-tree-without-an-actor)           | `@understudy-build/fsm/compose`    | Immutable parent + children tree returned by `position(model)`.  |
| [`RegionData<P>`](composition.md#run-regions-that-share-events)            | `@understudy-build/fsm/compose`    | Snapshot record of a `parallel` state (`{ door: typeof door }`). |

## Use existing state and event types

Most machines let TypeScript infer states and events from the table. When your codebase already defines explicit state and event types (like XState's `setup({ types: {} as { ... } })`), pass them as a contract to `f.machine<Contract>()({ ... })` (see [`benchmarks/table-payment.ts`](../benchmarks/table-payment.ts)). Use `void` for states or events without data; `output` is optional too:

```ts
import * as f from "@understudy-build/fsm"

type Contract = {
  state: { open: { price: number | null }; sold: { price: number } }
  event: { quote: number; buy: void }
  reason: "no price"
}

const desk = f.machine<Contract>()({
  initial: { state: "open", data: { price: null } },
  // `internal` events work in pure steps and replay, but actors hide them from view.send and reject them in attempt.
  internal: ["quote"],
  states: {
    open: {
      quote: f.stay((_, price) => ({ price })),
      buy: f.to("sold", ({ price }) => (price === null ? f.refuse("no price") : { price })),
    },
    sold: {},
  },
})

console.log(f.actor(desk).view.send.buy?.()) // { status: "refused", reason: "no price" }
```

- A bare target forwards the payload if the destination [accepts data](#choose-what-enters-state). Use `f.to("ready", mapper)` to compute the value.
- Inferred machines also accept `internal` alongside `starts`: `f.machine({ initial, states, internal })`. Tasks, timers, watches, children, and joins automatically keep their own reply events private.
- On schema states, `event` types the raw input and `state` types the parsed output.
