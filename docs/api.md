# Core API

Use `view.send` for actions tied to the state a user saw. Use `actor.attempt` for external events that should reach whichever state is active when they arrive.

## Run an actor

```ts
import * as f from "@understudy-build/fsm"

const review = f.machine("draft", {
  draft: { submit: "pending" },
  pending: { approve: "published", reject: "draft" },
  published: {},
})

const post = f.actor(review)
const states: string[] = []
const unsubscribe = post.subscribe(({ state }) => states.push(state))

const draft = post.view
if (draft.is("draft")) draft.send.submit()

const pending = post.view
if (pending.is("pending")) pending.send.approve()
console.log(states) // ["pending", "published"]

unsubscribe()
post.stop()
```

Read `post.get()` for the initial snapshot. Subscribers receive subsequent commits, including updates within a state. A refusal sends no notification.

An actor starts work immediately by default. Reaching a state with no outgoing events does not stop it. Call `stop()` when the session ends. The last snapshot remains readable and further sends return `stale`.

| When you need to                              | Use                                                                | Effect                                                                          |
| --------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Handle a UI interaction                       | [`view.send.save()`](#reject-stale-clicks)                         | Belongs to the captured visit. The step includes task promises.                 |
| Deliver a decoded socket message              | `app.attempt(event)`                                               | Tries the active state at delivery. Returns a plain step without task promises. |
| Check whether a control belongs here          | `view.accepts("save")`                                             | Checks for a handler without running it.                                        |
| Check whether a payload can pass              | `app.can("save", data)`                                            | Evaluates transition logic and schemas without committing.                      |
| Calculate the next state without running work | [`machine.step(state, event)`](#test-transitions-without-an-actor) | Requires a legal event. Use `machine.attempt` if the state might ignore it.     |

## Narrow a live view

Check `view.state` or call `view.is(...)` before reading state-specific data or sending a state-specific event. TypeScript narrows both on the same view. Reading `app.view` again can give you a different visit.

```ts
import * as f from "@understudy-build/fsm"

const upload = f.machine("idle", {
  idle: { start: "uploading" },
  uploading: f.on(f.data<{ file: string }>, { cancel: "idle", fail: "failed" }),
  failed: { start: "uploading" },
})

const app = f.actor(upload)
const initial = app.view
if (initial.is("idle")) initial.send.start({ file: "pier.jpg" })

const view = app.view
if (view.is("uploading")) {
  console.log(view.data.file) // pier.jpg
  console.log(view.send.cancel().status) // accepted
}
console.log(app.get()) // { state: "idle" }
app.stop()

// Typecheck a forbidden action without running it.
export function checkIdle(current: f.ViewOf<typeof upload>) {
  if (current.is("idle")) {
    // @ts-expect-error Only uploading handles cancel.
    current.send.cancel()
  }
}
```

For a shared control, check `view.accepts("cancel")` to narrow to every state with that handler. Checking `view.send.cancel` narrows just the method. Use `view.send.cancel?.()` only when ignoring an unavailable action is intentional.

Use [`view.match`](reference/matching.md) when every state needs its own handler.

- `view.is` and `view.accepts` narrow only for a literal name; passing a union variable returns a plain boolean.
- `view.is` also accepts a [group](composition.md#share-a-child-across-states) (`view.is(editor.groups.open)`). Use `view.hasChild("approval")` before reading a [conditional child](composition.md#conditional-and-keyed-children).

### Select a view

Use `f.select(view, target)` when you need the narrowed view as a value. It returns the original view if `view.is(target)` succeeds and `undefined` if the view is missing or in another state. The result keeps its data, sends, children and methods.

The [auto-save editor](../examples/editor.ts) has a draft child while the writer edits or previews a document. Read the queued text only during a save, or offer a retry only after a failure.

```ts
import * as f from "@understudy-build/fsm"

import { editor } from "./editor.js"

export function saveStatus(view: f.ViewOf<typeof editor>) {
  const draft = view.children.draft
  return {
    queued: f.select(draft, "saving")?.data.queued,
    failed: f.select(draft, "failed"),
  }
}
```

A [nested state](composition.md) accepts a leaf name such as `"active.playing"` or a prefix such as `"active"`. For a flat group, pass the group itself, as in `f.select(view, editor.groups.open)`. A union of targets gives the union of their possible views.

Selection reads one snapshot. It creates no subscription. Read the current view inside a [reactive expression](frameworks.md#solid) to follow changes. A captured send still belongs to its [original visit](#reject-stale-clicks).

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

const post = f.actor(review)
const { view } = post
if (view.is("draft")) {
  // view.accepts checks whether this state lists the event (fast, does not run guards).
  console.log(view.accepts("submit")) // true, a draft accepts submit
  // actor.can also runs the transition function and any schema.
  console.log(post.can("submit")) // false, the title is empty

  // TypeScript preserves the literal "missing title" as the refusal reason.
  console.log(view.send.submit()) // { status: "refused", reason: "missing title" }
}
post.view.send.edit?.({ title: "Field notes" })
console.log(post.view.send.submit?.().status) // accepted
post.stop()
```

- A refusal keeps the current visit and its actions valid.
- Use `view.accepts` to decide whether to show a control, and `actor.can` to decide whether to enable it. Because `can` runs your transition function and destination schema, keep both pure.
- Mappers replace the whole value. Return a new object with every field you want to keep. Return `undefined` to enter a state without data.

## Try branches in order

An array tries each branch in order. Return `f.skip` to fall through to the next branch. Returning `f.refuse(reason)` stops immediately instead of falling through, and the last branch must decide.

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

Capture the action when rendering the control. Reading `actor.view` inside a delayed callback would target the latest visit, which may belong to a different file.

```ts
import * as f from "@understudy-build/fsm"

const gallery = f.machine("grid", {
  grid: { open: "preview" },
  preview: f.on(f.data<{ file: string }>, {
    open: f.to("preview"),
    close: "grid",
  }),
})

const viewer = f.actor(gallery)
viewer.view.send.open({ file: "pier.jpg" })

const pier = viewer.view
if (pier.is("preview")) {
  const closePier = pier.send.close
  pier.send.open({ file: "beach.jpg" })
  console.log(closePier().status) // stale
  console.log(viewer.get()) // { state: "preview", data: { file: "beach.jpg" } }
}

console.log(viewer.attempt("close").status) // accepted
console.log(viewer.get()) // { state: "grid" }
viewer.stop()
```

Decode socket or queue messages before passing them to `actor.attempt(message)`. An event with no handler in the active state returns `ignored`.

## Re-enter or stay

When an event keeps the same state name, you must explicitly choose whether to update in place or restart the state:

- **`f.stay(...)`** updates `data` within the visit. Actions stay valid. A change to a task’s key or condition can still restart or stop it.
- **`f.to("editing")`** exits and re-enters `editing`, restarting its tasks and timers and invalidating older `view.send` handles.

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

| What happens to                   | Re-enter (`f.to("editing")`)                              | `f.stay`                                                                                                                                                                      |
| --------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Event payload type                | Target state's data, or the function's 2nd parameter      | Current state's data, or the function's 2nd parameter                                                                                                                         |
| Previously captured `view.send`   | Returns `{ status: "stale" }`                             | Keeps working                                                                                                                                                                 |
| Tasks, timers, watches, children  | Restart; in-flight task promises resolve as `"cancelled"` | Continue while [keys and conditions](work.md#choose-when-work-restarts) stay the same. Accepted public events reset a [`debounce`](timing.md#absolute-deadlines-and-debounce) |
| Work declared on a shared `group` | Continues while its key and condition stay the same       | Continues while its key and condition stay the same                                                                                                                           |
| `step.kind`                       | `"enter"`                                                 | `"stay"`                                                                                                                                                                      |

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
- `done` and `fail` accept a state name, `f.to`, `f.stay` or an array of branches. A mapper [knows the result](work.md#map-a-service-result) of an inline service.
- If an `f.stay` can update data while a task runs, TypeScript requires `input` or `key` on the task so you decide [when it restarts](work.md#choose-when-work-restarts).
- Task and timer replies are private: callers cannot forge them through `view.send`.

## Choose what enters state

A direct transition such as `open: "draft"` takes its payload type from the destination. TypeScript resolves the destination in this order.

1. An explicit `f.data<T>`, `f.returns(fn)` or `f.schema(validator)` fixes the type. A schema accepts its input type and stores its parsed output. Use `f.discard` to keep the state empty.
2. Otherwise, TypeScript combines incoming values from mappers, successful tasks, watches and child completions into a union. With `emit`, only the first argument becomes data. Neither `f.skip` nor `f.refuse` contributes a value.
3. Without incoming values, the state must satisfy [all its `f.run` parameters](work.md#race-two-lookups). If nothing requires data, the event takes no argument.
4. Starting data, `{ state, data }`, types the first state when the rules above find nothing, or only values that fit it.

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
- Types with methods (classes, `ReadonlyMap`) allow subtypes, and `any` is unchecked. Inside a [generic function](reference/types.md#reuse-a-machine-for-any-type), an open `T extends Article` is not excess-checked because `T`'s fields are unknown.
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

`starts` is compile-time only; [`f.analyze`](testing.md#verify-reachability-and-invariants) still reports those states as `unreachable` from `initial`.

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

In development, [`f.explain(step)`](inspection.md#follow-one-send) tells you in plain English why a click did nothing, and `f.explain(app)` explains what an actor is waiting for. In code, inspect `step.status`:

| `step.status` | Cause                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------- |
| `accepted`    | Transition committed. Step holds the new `state`, `data`, `kind`, and `outputs`.                               |
| `ignored`     | Current state does not list that event.                                                                        |
| `refused`     | A mapper returned `f.refuse(reason)` or a destination schema rejected the input.                               |
| `stale`       | The `view` came from an older visit (the state was left or re-entered, the child closed or the actor stopped). |
| `queued`      | Sent synchronously while another transition was already running (re-entrant send).                             |

Use [`step.match`](reference/matching.md) on the return value of `view.send` for the immediate status. An accepted step has both a `status` and a `state`. Its handler is `accepted` and receives the original step, so you can pass it to [`waitFor`](workflows.md#follow-a-payment-through-confirmation).

Use [`result.match`](reference/matching.md) on an awaited task for its [outcome](work.md#handle-interruptions). Both matchers require every possible status unless you include `otherwise`. Results from pure transitions, `actor.attempt` and `waitFor` are plain data.

- Queued sends run in order against whichever state is active when their turn comes. A queued send or task reply from a visit that has since ended is dropped. For a queued send, [task promises](work.md#handle-interruptions) and [`waitFor`](workflows.md#follow-a-payment-through-confirmation) carry the eventual refusal.
- A [schema refusal](persistence.md#validate-state-fields) carries `{ type: "invalid", state, issues }`. For a specific `view.send` or `machine.next` method, TypeScript includes only the schemas that event can reach. If the mapper can also refuse, TypeScript includes its reasons in the union.
- See [error handling](reference/errors.md) for failed tasks, invalid replies, thrown exceptions and compiler diagnostics.

## Test transitions without an actor

Use pure transitions for tests and backend handlers that must decide the next state without starting tasks or timers.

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

An accepted step has the same `{ state, data }` shape as a snapshot (plus `status`, `kind`, and `outputs`), so you can pass it directly into the next `step` or `attempt`. For events with payloads, use `{ type: "open", data: { file } }`. The same shape works in `replay`, `verify` and recorded traces.

## Actor options

| Option                       | When to set it                                                                                                                                                                                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initial` or `restore`       | Start at a [snapshot](persistence.md#save-and-restore-a-snapshot) or [continue from a saved tree](persistence.md#continue-running-work-after-a-restart). Omit both to use the machine’s initial state.                                         |
| `tasks`, `watch`, `children` | [Provide services](work.md#read-a-task-outcome), [subscribe to streams](activities.md#streams-and-subscriptions) or [configure children](composition.md#return-a-child-result-to-its-parent). TypeScript requires each missing implementation. |
| `run: "observed"`            | [Run work while subscribed](frameworks.md#choose-what-survives-unmount). The last unsubscribe pauses work. Tasks marked `onUnsubscribe: "finish"` may finish.                                                                                  |
| `onOutput`                   | [Handle outputs](workflows.md#report-a-transition-without-a-caller). Required when the machine emits.                                                                                                                                          |
| `onError`                    | [Report failures](reference/errors.md#exceptions-and-recovery) including service rejections handled by `fail`.                                                                                                                                 |
| `clock`                      | Use a [virtual clock](timing.md) in place of real time.                                                                                                                                                                                        |
| `maxSteps`                   | Bound synchronous feedback per turn. Defaults to `10_000`.                                                                                                                                                                                     |
