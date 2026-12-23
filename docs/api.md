# Core API

A **machine** defines the states of a workflow and the events each state accepts. An [**actor**](../README.md#run-a-search) runs that machine, holds the current state, and [manages its async tasks](work.md). Its `view` bundles the active state (`state`), its typed payload (`data`), and a `send` object containing only the events valid right now.

This page covers everything `@local/fsm` exports, ordered from most common to least common. Start with [the README](../README.md) or [Coming from XState v5 / v6](from-xstate.md).

| To                                | Use                                                                                                      |
| --------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Declare a machine and its states  | `f.machine`, `f.state<T>()`, [`f.schema`](persistence.md#validate-state-fields) for untrusted data       |
| Transition on an event            | A state name, `f.to`, [`f.stay`](#re-enter-or-stay)                                                      |
| Reject an event or chain branches | [`f.refuse`](#edit-data-and-refuse-events), or [`f.skip`](#try-branches-in-order) to try the next branch |
| Run async work or timers on entry | [`f.task`, `f.after`](#start-work-on-entry)                                                              |
| Run the machine                   | `f.actor`                                                                                                |
| Catch runtime errors              | [`f.ValidationError`, `f.FeedbackLoop`](#diagnose-a-missing-update)                                      |

## Edit data and refuse events

Unlike XState's shared `context`, each state owns its own `data`. Naming another state directly (`open: "draft"`) tells TypeScript the event carries that target state's data. `f.stay()` does the same for the current state. Pass a function `(currentData, eventPayload) => nextData` to compute the next data or reject the event with `f.refuse(reason)`.

```ts
import * as f from "@local/fsm"

// Reuse a state data declaration across multiple states (still compile-time only).
const article = f.state<{ title: string }>()

const review = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: article({
      // f.stay() with no function replaces draft's data with the event payload ({ title: string }).
      edit: f.stay(),
      // Return f.refuse(reason) to reject the transition without changing state.
      submit: f.to("pending", (draft) => {
        const title = draft.title.trim()
        if (!title) return f.refuse("missing title")
        return { title }
      }),
    }),
    // No events listed -> terminal state holding `{ title: string }`.
    pending: article,
  },
)

const post = f.actor(review) // starts running immediately (no .start())
const { view } = post
if (view.is("draft")) {
  // view.accepts checks whether this state lists the event (fast, does not run guards).
  console.log(view.accepts("submit")) // true, a draft accepts submit
  // actor.can also runs the transition function and any schema (like XState state.can).
  console.log(post.can("submit")) // false, the title is empty

  console.log(view.send.submit()) // { status: "refused", reason: "missing title" }
}
post.view.send.edit?.({ title: "Field notes" })
console.log(post.view.send.submit?.().status) // accepted
```

- A refusal changes nothing: `view.send` handles captured before it stay valid, and subscribers are not notified.
- Use `view.accepts` to decide whether to show a control, and `actor.can` to decide whether to enable it. Because `can` runs your transition function and destination schema, keep both pure.
- Transition functions replace the state's data rather than merging it (unlike XState `assign` shallow merges). Always return unchanged fields too, and return a new object so selectors and restart keys detect the change. When moving into a state with no data, return `undefined`.

## Try branches in order

An array of transitions works like XState's guarded transition array: branches run top to bottom. Return `f.skip` to fall through to the next branch. Returning `f.refuse(reason)` stops immediately instead of falling through, and the last branch must decide.

```ts
import * as f from "@local/fsm"

const login = f.machine(
  { state: "password", data: { attempts: 0 } },
  {
    password: f.state<{ attempts: number }>()({
      reject: [
        // Return undefined when moving to a state that declares no data (`locked: {}`).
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
import * as f from "@local/fsm"

const gallery = f.machine("grid", {
  grid: { open: "preview" },
  preview: f.state<{ file: string }>()({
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
import * as f from "@local/fsm"

const note = f.machine(
  { state: "editing", data: { text: "" } },
  {
    editing: f.state<{ text: string }>()({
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

`f.task` runs an async function on state entry (like XState `invoke` + `fromPromise`), and `f.after` runs a timer (like XState `after`). Leaving or re-entering the state aborts the task's `AbortSignal` and clears the timer automatically — `cancel` needs no cleanup code.

```ts
import * as f from "@local/fsm"

const report = f.machine("idle", {
  idle: { open: "loading" },
  loading: f.state<{ id: string }>()({
    cancel: "idle",
    fetch: f.task({
      input: "id", // passes data.id to tasks.fetch (omit to pass all of data)
      done: "ready", // return type inferred from ready: { rows: number }
      fail: f.to("failed", (_, error) => ({ message: String(error) })),
    }),
    timeout: f.after(
      5_000,
      f.to("failed", () => ({ message: "Timed out" })),
    ),
  }),
  ready: f.state<{ rows: number }>()({ close: "idle" }),
  failed: f.state<{ message: string }>()({ retry: "idle" }),
})

const app = f.actor(report, {
  tasks: {
    async fetch(id, { signal }) {
      signal.throwIfAborted()
      if (id !== "may") throw new Error("No such report")
      return { rows: 31 }
    },
  },
})

// Await the task started by this send. Task promises never reject.
await app.view.send.open?.({ id: "may" }).tasks.fetch
console.log(app.get()) // { state: "ready", data: { rows: 31 } }

app.view.send.close?.()
await app.view.send.open?.({ id: "june" }).tasks.fetch
console.log(app.get()) // { state: "failed", data: { message: "Error: No such report" } }
app.stop()
```

- `done` and `fail` accept anything an event accepts: a state name, `f.to`, `f.stay`, or an array of branches.
- If an `f.stay` can update data while a task runs, TypeScript requires `input` or `key` on the task so you decide [when it restarts](work.md#choose-when-work-restarts).
- Task and timer replies are private: callers cannot forge them through `view.send`.

Next: [task outcomes and cancellation](work.md#read-a-task-outcome), or [auto-save with a timer + task](timing.md#auto-save-while-the-user-keeps-typing).

## Narrow a live view

A `view` is a discriminated union keyed by `state`. Narrow it with `view.state === ...`, `view.is(...)`, or `view.match(...)`:

```ts
import * as f from "@local/fsm"

const upload = f.machine("idle", {
  idle: { start: "uploading" },
  uploading: f.state<{ file: string }>()({ cancel: "idle", fail: "failed" }),
  failed: { start: "uploading" },
})

const app = f.actor(upload)
app.view.send.start?.({ file: "pier.jpg" })

const { view } = app
// view.is narrows view.data and view.send (same as `if (view.state === "uploading")`).
if (view.is("uploading")) console.log(view.data.file) // pier.jpg

// Pass `{ otherwise }` when you only want to handle a subset of states.
// Without `otherwise`, TypeScript requires an arm for every state.
const label = view.match(
  { uploading: ({ data }) => `Uploading ${data.file}` },
  { otherwise: ({ state }) => state },
)
console.log(label) // Uploading pier.jpg
```

On an unnarrowed `view`, events valid in only some states are typed as optional (`view.send.cancel?.()`), so a shared toolbar can write `disabled={!view.send.cancel}` without checking every state name.

- Read `actor.view` again after each transition, or let a [framework hook](frameworks.md) re-render with the new view. Outside a framework, subscribe with `actor.subscribe(listener)`.
- `view.is` and `view.accepts` narrow only for a literal name; passing a union variable returns a plain boolean.
- `view.is` also accepts a [group](composition.md#share-a-child-across-states) (`view.is(editor.groups.open)`). Use `view.hasChild("approval")` before reading a [conditional child](composition.md#conditional-and-keyed-children).

## Choose what enters state

Because `f.state<T>()` exists only in TypeScript, a direct transition (bare state name, `f.to(name)`, or `f.stay()` with no function) stores whatever object you pass at runtime. To keep undeclared fields from leaking into state, TypeScript rejects excess properties even on variables — not just object literals. Use a transition function to pick the fields you want:

```ts
import * as f from "@local/fsm"

type Article = { title: string }
const editor = f.machine("idle", {
  idle: {
    open: "draft", // direct transition: rejects any object with extra fields
    copy: f.to("draft", (_, { title }: Article) => ({ title })), // picks only `title`
  },
  draft: f.state<Article>(),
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
import * as f from "@local/fsm"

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

- State with no data: `closed: {}` (`data` is `undefined`).
- State with data and no outgoing events: `ready: f.state<Report>()` (no second call).
- Initial state that declares data: pass `{ state, data }` as the first argument to `f.machine` (and as `initial` to `f.actor`).

```ts
import * as f from "@local/fsm"

const count = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<string>()({
    lookup: f.task({ done: "ready", fail: "idle" }),
  }),
  // Declare arrays `readonly` so [...words, word] satisfies the excess/mutability check.
  ready: f.state<readonly string[]>()({
    add: f.stay((words, word: string) => [...words, word]),
  }),
})

const app = f.actor(count, { tasks: { lookup: async (text) => text.split(" ") } })
await app.view.send.search?.("Pont Neuf").tasks.lookup
app.view.send.add?.("Paris")
console.log(app.get()) // { state: "ready", data: ["Pont", "Neuf", "Paris"] }
app.stop()
```

- Declare arrays `readonly` when updating them immutably (`[...words, word]`); a mutable `string[]` rejects readonly results.
- Untyped values like `JSON.parse(...)` can enter only `f.state<unknown>()` or `f.state<any>()` unless you [parse them with a schema](persistence.md#validate-state-fields).

## Diagnose a missing update

In development, [`explain(view.send.save())`](inspection.md#follow-one-send) from `@local/fsm/inspect` tells you in plain English why a click did nothing, and `explain(app)` explains what an actor is waiting for. In code, inspect `step.status`:

| `step.status` | Cause                                                                                        |
| ------------- | -------------------------------------------------------------------------------------------- |
| `accepted`    | Transition committed. Step holds the new `state`, `data`, `kind`, and `outputs`.             |
| `ignored`     | Current state does not list that event.                                                      |
| `refused`     | Transition function returned `f.refuse(reason)`.                                             |
| `stale`       | The `view` came from an older visit (the state was left or re-entered, or the child closed). |
| `queued`      | Sent synchronously while another transition was already running (re-entrant send).           |

- Queued sends run in order against whichever state is active when their turn comes. A queued send or task reply from a visit that has since ended is dropped. If a queued send is refused, only [its task promises](work.md#handle-interruptions) report the refusal.
- Exceptions in a direct transition function or schema (`f.ValidationError`) throw synchronously to the caller and leave the state unchanged.
- Exceptions in queued events, tasks, observers, or `onOutput` go to `onError` (if omitted, or if `onError` throws, the actor rethrows in a microtask and keeps running).
- Failed tasks, watches, batches, and resources take their `fail` route AND report to `onError` before transitioning. Without `onError` they stay silent because the machine handled the failure. Cancellation is not an error.
- An infinite synchronous send loop (e.g. a subscriber sending events back to the actor) throws `f.FeedbackLoop` after `maxSteps` steps (default `10_000`).

## Test transitions without an actor

A machine is also a pure transition function — no actor, timers, or tasks are started:

- `machine.next` chains a known valid path (invalid events fail to compile).
- `machine.step(state, event)` takes a single valid event from a known state (invalid events fail to compile).
- `machine.attempt(state, event)` tries any event and returns `{ status: "ignored" }` if the state does not list it.

```ts
import * as f from "@local/fsm"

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

Wrap `f.machine(...)` inside a generic function and use `<T>` like any normal type — no casts or helper wrappers needed. [`examples/picker.ts`](../examples/picker.ts) builds a reusable async search picker for any item type:

```ts
import { createPicker } from "./picker.js"

// Caller's item type ({ title, year }) flows through the actor, view, and events.
const books = createPicker(async (query: string) => [{ title: query, year: 1998 }])
await books.view.send.type?.("Paris").tasks.search

const found = books.view
if (found.is("open")) found.send.pick(found.data[0]!)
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
| `f.ReasonOf<M>`                  | Union of all `f.refuse(...)` reasons.                                                                                                   |
| `f.ViewOf<M, K>`                 | Live view type (omit `K` for all states).                                                                                               |
| `f.ActorOf<M>`                   | Actor type returned by `f.actor(machine, ...)`.                                                                                         |
| `f.TasksOf<M>`, `f.TaskOf<M, N>` | Object of all task functions, or one task by name. A [`resource`](activities.md#compensating-resource-cleanup) adds `"<name>.release"`. |

Subpath helper types:

| Type                                                                       | Import from             | Resolves to                                                      |
| -------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------- |
| [`OutputOf<M>`](workflows.md#report-a-transition-without-a-caller)         | `@local/fsm/workflow`   | Union of `emit(...)` outputs.                                    |
| [`WatchesOf<M>`, `WatchOf<M, N>`](activities.md#streams-and-subscriptions) | `@local/fsm/activities` | All watch runners, or one by name.                               |
| [`ChildOf<M>`](composition.md#share-a-child-across-states)                 | `@local/fsm/compose`    | Child actor handle (same as an actor, without `stop`).           |
| [`TreeOf<M>`](composition.md#step-a-child-tree-without-an-actor)           | `@local/fsm/compose`    | Immutable parent + children tree returned by `position(model)`.  |
| [`RegionData<P>`](composition.md#run-regions-that-share-events)            | `@local/fsm/compose`    | Snapshot record of a `parallel` state (`{ door: typeof door }`). |

## Use existing state and event types

Most machines let TypeScript infer states and events from the table. When your codebase already defines explicit state and event types (like XState's `setup({ types: {} as { ... } })`), pass them as a contract to `f.machine<Contract>()({ ... })` (see [`examples/search.ts`](../examples/search.ts)). Use `void` for states or events without data; `output` is optional too:

```ts
import * as f from "@local/fsm"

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

- A bare target name stores the event payload only when the state declares data (`ready: f.state<Report>()`), or use `f.to("ready", mapper)`.
- Inferred machines also accept `internal` alongside `starts`: `f.machine({ initial, states, internal })`. Tasks, timers, watches, children, and joins automatically keep their own reply events private.
- On schema states, `event` types the raw input and `state` types the parsed output.
