# Core API

A machine defines which events each state takes. An [actor](../README.md#run-a-search) owns the current state and [runs its tasks](work.md). Its `view` is that state: the name in `state`, the `data`, and one method in `send` for each event the state takes.

This page covers everything `@local/fsm` exports, in the order an app usually needs it. Start with [the README](../README.md), which builds a search and a form.

| To                               | Use                                                                                                      |
| -------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Declare a machine and its states | `f.machine`, `f.state<T>()`, [`f.schema`](persistence.md#validate-state-fields) for untrusted data       |
| Move on an event                 | A state name, `f.to`, [`f.stay`](#re-enter-or-stay)                                                      |
| Turn an event down               | [`f.refuse`](#edit-data-and-refuse-events), or [`f.skip`](#try-branches-in-order) to try the next branch |
| Start work on entry              | [`f.task`, `f.after`](#start-work-on-entry)                                                              |
| Run it                           | `f.actor`                                                                                                |
| Recognize an error               | [`f.ValidationError`, `f.FeedbackLoop`](#diagnose-a-missing-update)                                      |

## Edit data and refuse events

Name another state when the event carries the data that it stores. TypeScript takes the event's type from that state. `f.stay()` does the same for the current state. Use a mapper to compute the data or to refuse.

```ts
import * as f from "@local/fsm"

const article = f.state<{ title: string }>()
const review = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: article({
      edit: f.stay(),
      submit: f.to("pending", (draft) => {
        const title = draft.title.trim()
        if (!title) return f.refuse("missing title")
        return { title }
      }),
    }),
    pending: article,
  },
)

const post = f.actor(review)
const { view } = post
if (view.is("draft")) {
  console.log(view.accepts("submit")) // true, a draft accepts submit
  console.log(post.can("submit")) // false, the title is empty

  console.log(view.send.submit()) // { status: "refused", reason: "missing title" }
}
post.view.send.edit?.({ title: "Field notes" })
console.log(post.view.send.submit?.().status) // accepted
```

- A refusal changes nothing: sends captured before it still work, and subscribers are not notified.
- Use `view.accepts` to decide whether to show a control and `post.can` to decide whether to enable it. `post.can` runs the mapper and any destination schema, so keep both pure.
- A mapper replaces the data. Return unchanged fields too, and a new object: selectors and restart keys compare by identity. A mapper into a state without data returns nothing.

## Try branches in order

A list of branches runs from the top. `f.skip` moves to the next branch, a refusal stops there, and the last branch must decide.

```ts
import * as f from "@local/fsm"

const login = f.machine(
  { state: "password", data: { attempts: 0 } },
  {
    password: f.state<{ attempts: number }>()({
      reject: [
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

A send belongs to the view it was read from. Once the state of that view is left or entered again, calling the send returns `stale`, even when the next screen has the same name.

```ts
import * as f from "@local/fsm"

const gallery = f.machine("grid", {
  grid: { open: "preview" },
  preview: f.state<{ file: string }>()({ open: f.to("preview"), close: "grid" }),
})

const viewer = f.actor(gallery)
viewer.view.send.open({ file: "pier.jpg" })
const pier = viewer.view
pier.send.open({ file: "beach.jpg" })

console.log(pier.send.close?.()) // { status: "stale" }
console.log(viewer.get()) // { state: "preview", data: { file: "beach.jpg" } }
viewer.view.send.close?.()
console.log(viewer.get()) // { state: "grid" }
```

A message from a socket or a queue belongs to no view. Deliver it to whichever state is active with `actor.attempt("open", { file })`, or `actor.attempt(message)` when its type is known only at run time.

## Re-enter or stay

An event that keeps the same state name says which of two things it means. `f.stay` updates the data and leaves the work running. `f.to("editing")` leaves the state and enters it again, which starts its work over. The bare name would hide that restart, so TypeScript rejects it in the state's own events.

```ts
import * as f from "@local/fsm"

const note = f.machine(
  { state: "editing", data: { text: "" } },
  {
    editing: f.state<{ text: string }>()({
      replace: f.to("editing"),
      append: f.stay(({ text }, more: string) => ({ text: text + more })),
      lock: f.after(60_000, "locked"),
    }),
    locked: {},
  },
)

const app = f.actor(note)
const { view } = app
if (view.is("editing")) {
  view.send.append("Pier")
  console.log(view.send.append(" at dusk").status) // accepted
  view.send.replace({ text: "Beach" })
  console.log(view.send.append(" at noon")) // { status: "stale" }
}
console.log(app.get()) // { state: "editing", data: { text: "Beach" } }
app.stop()
```

Here `replace` also gives `lock` a new 60 seconds. `append` leaves it running.

| What happens to                     | Re-enter (`f.to("editing")`)                                | `f.stay`                                                                                                                                                       |
| ----------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The type of the event's data        | Comes from the state, or from the mapper if you pass one    | Comes from the state, or from the mapper if you pass one                                                                                                       |
| Sends captured before               | Return `stale`                                              | Still work                                                                                                                                                     |
| Tasks, timers, watches and children | Restart, and a pending task promise resolves as `cancelled` | Continue, unless [their key changes](work.md#choose-when-work-restarts). Any accepted event restarts a [`debounce`](timing.md#absolute-deadlines-and-debounce) |
| Work declared on a shared group     | Continues, unless its key changes                           | Continues, unless its key changes                                                                                                                              |
| `kind` on the step                  | `"enter"`                                                   | `"stay"`                                                                                                                                                       |

Use `f.stay` unless work should start over, as in [a debounced edit](timing.md#auto-save-while-the-user-keeps-typing). A group's shared events may name one of its members, because the event usually arrives from another one.

## Start work on entry

`f.task` calls a service when its state is entered, and `f.after` moves on after a delay. Leaving the state aborts the call and clears the timer, so `cancel` needs no cleanup code.

```ts
import * as f from "@local/fsm"

const report = f.machine("idle", {
  idle: { open: "loading" },
  loading: f.state<{ id: string }>()({
    cancel: "idle",
    fetch: f.task({
      input: "id",
      done: "ready",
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
await app.view.send.open?.({ id: "may" }).tasks.fetch
console.log(app.get()) // { state: "ready", data: { rows: 31 } }
app.view.send.close?.()
await app.view.send.open?.({ id: "june" }).tasks.fetch
console.log(app.get()) // { state: "failed", data: { message: "Error: No such report" } }
app.stop()
```

- `input` names the field that the service receives. Without it, the service receives all the data.
- `done` and `fail` take what any event takes: a state name, `f.to`, `f.stay` or a list of branches.
- When an `f.stay` can change the data during a task, the task [needs `input` or `key`](work.md#choose-when-work-restarts).
- Your code cannot send the replies of tasks and timers. They stay out of `send`.

[Read what a task promise can resolve to](work.md#read-a-task-outcome), or [combine a timer with a task to save while the user types](timing.md#auto-save-while-the-user-keeps-typing).

## Narrow a live view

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
if (view.is("uploading")) console.log(view.data.file) // pier.jpg
const label = view.match(
  { uploading: ({ data }) => `Uploading ${data.file}` },
  { otherwise: ({ state }) => state },
)
console.log(label) // Uploading pier.jpg
```

`send` offers exactly what a narrowed state accepts. On a view that could be in several states, an event that only some accept is optional, so a toolbar can write `view.send.cancel?.()` or `disabled={!view.send.cancel}`.

- A view is one moment. Read `actor.view` again after each change, or let a [framework hook](frameworks.md) do it. Outside a framework, `actor.subscribe(listener)` reports each change.
- Without `otherwise`, [`view.match`](../README.md#build-a-form-in-react) must cover every state.
- `view.is` and `view.accepts` narrow for a literal name. A union of names gives a plain boolean.
- `view.is` also accepts a [group](composition.md#share-a-child-across-states), as in `view.is(editor.groups.open)`. Check `view.hasChild("approval")` before reading a [conditional child](composition.md#conditional-and-keyed-children).

## Choose what enters state

`f.state<T>()` exists only in the type system, so a direct transition stores whatever it receives. TypeScript therefore rejects data with a field that the state does not declare, in a variable as in a literal. Use a mapper to select the fields.

```ts
import * as f from "@local/fsm"

type Article = { title: string }
const editor = f.machine("idle", {
  idle: {
    open: "draft",
    copy: f.to("draft", (_, { title }: Article) => ({ title })),
  },
  draft: f.state<Article>(),
})

const article = { title: "Field notes", revision: 3 }
console.log(editor.next.copy(article).data) // { title: "Field notes" }
// @ts-expect-error Unknown field 'revision'
editor.next.open(article)
```

- A direct transition is a bare state name, `f.to(name)` or `f.stay()` without a mapper. The rule covers every send, `attempt`, `can` and `step`, the data a machine or an actor starts with, and the result of a task whose `done` is a bare name.
- On an actor, `attempt` and `can` check an event against every state that stores its data directly, because the current state is known only at run time.
- A type with methods, such as a class or a `ReadonlyMap`, accepts any subtype. A value typed `any` is not checked.
- Inside a [generic function](#reuse-a-machine-for-any-type), a value of type `T extends Article` is not checked for more fields, because nobody knows the fields of `T` yet.

For untrusted input, declare the row with [`f.schema(validator)`](persistence.md#validate-state-fields). It parses every transition into the state, and the validator decides what happens to unknown keys.

### Reach every state

A state that no event can enter is usually a typo or a leftover, so it fails to compile with `No event leads to 'imported'`. The check follows every edge from the initial state: events, task and child results, timers, watches, [`when`](workflows.md#skip-a-state-that-has-nothing-to-do) and [`history`](composition.md#nest-states-and-restore-history). A pair of states that lead only to each other also fails.

An actor can start in a state that no event enters, for example with [`initial`](persistence.md#validate-state-fields) from a file import or an old snapshot. List such states in `starts`:

```ts
import * as f from "@local/fsm"

const quote = f.machine({
  initial: "draft",
  starts: ["imported"],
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

`starts` exists only in the type system. [`check.analyze`](testing.md#verify-reachability-and-invariants) still lists these states as `unreachable`, because it follows the edges from `initial`.

## Store any type of data

`data` can be a record, a string, a list, a `Date`, a `Map` or an instance of your own class. The library stores the value itself, by reference. A state without data is a plain row such as `closed: {}`, and its `data` is `undefined`. A state with data and no events is the declaration alone, such as `ready: f.state<Report>()`.

```ts
import * as f from "@local/fsm"

const count = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<string>()({
    lookup: f.task({ done: "ready", fail: "idle" }),
  }),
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

TypeScript compares a mapper's result with the state it enters:

- Declare a list `readonly`, as above, to build it with `[...words, word]`. A mutable `string[]` rejects both that result and any readonly list.
- An untyped value such as the result of `JSON.parse` enters only `f.state<unknown>()` or `f.state<any>()`. [Decode it](persistence.md#validate-state-fields) for any other state.

When the first state needs data, start in `{ state, data }`: `f.machine({ state: "draft", data: { title: "" } }, rows)`. An actor's `initial`, `step` and a snapshot take the same shape.

## Diagnose a missing update

Before you run it, [`explain(machine)`](inspection.md#read-a-machine) lists what each state takes and starts. In development, wrap the send: [`explain(view.send.save())`](inspection.md#follow-one-send) from `@local/fsm/inspect` says in words what happened to it and why. `explain(app)` does the same for a state that never ends. In code, read the `status` of the step.

| Status     | Cause                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------ |
| `accepted` | The transition committed. The step carries the new `state` and `data`.                     |
| `ignored`  | The current state does not list the event.                                                 |
| `refused`  | A mapper returned `f.refuse(reason)`.                                                      |
| `stale`    | The state of the view was left or entered again, or the child closed. Read the view again. |
| `queued`   | Another transition is running. Inspect delivery order with `simulate`.                     |

- A message queued behind another transition goes to the state active when its turn comes. A queued send or activity reply is dropped if the state it belongs to was left or entered again in the meantime. If a queued send is refused, only [its task promises](work.md#handle-interruptions) say so.
- An error in a direct mapper, or an `f.ValidationError`, throws to the caller and leaves the state unchanged.
- Errors in queued events, workers and observers go to `onError`. Without one, or if it throws too, the actor rethrows them in a microtask and carries on.
- A failed task, watch, batch or resource takes its `fail` route, which picks the next state, and also reaches `onError`, before the transition. Without `onError` it stays silent, because the machine has handled it. Cancelled work is not a failure.
- An endless chain of sends, for example from a subscriber, throws `f.FeedbackLoop` after `maxSteps` synchronous steps (default `10_000`).

## Test transitions without an actor

Use `next` for a known path, `step` when you already have the state, and `attempt` when the state might not accept the event. The first two reject an unavailable event at compile time. None of them starts tasks or timers.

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

An accepted step is the new state with `status`, `kind` (`"enter"` or `"stay"`) and `outputs` added, so you can pass it straight to the next call. An event that carries data is one object here: `machine.step(state, { type: "open", data: { file } })`. Replay, `verify` and recorded traces use the same `{ type, data }` shape.

## Reuse a machine for any type

Declare the machine inside a generic function, and use the type parameter like any other type. Nothing else changes: the machine needs no cast, wrapper or annotation, and each caller keeps its own type. [`examples/picker.ts`](../examples/picker.ts) searches for items of any type and picks one:

```ts
import { createPicker } from "./picker.js"

const books = createPicker(async (query: string) => [{ title: query, year: 1998 }])
await books.view.send.type?.("Paris").tasks.search

const found = books.view
if (found.is("open")) found.send.pick(found.data[0]!)
const chosen = books.view
if (chosen.is("picked")) console.log(chosen.data.year) // 1998
books.stop()
```

TypeScript checks the machine once, while `T` is still open. A misspelled state, a missing task, an extra field or a `string` where the state holds `T` is an error there, as in a machine without type parameters. What depends on `T` works like this:

- Data that contains `T`, such as `{ value: T }`, is checked for extra fields. A value of type `T` itself only has to be assignable.
- A state or event of type `T` always takes data, even for `T | undefined`: pass `undefined` inside the function. A caller that chooses `void` sends without an argument.
- `match` on a task's result, and field names for `batch`, a keyed `watch` or a keyed child, need the values or fields of a type, so they reject an open `T`. Use `done` for the result and a function for the field: `batch<Row>()(({ ids }) => ids, routes)`. The `input` of a task accepts any field of what `T` extends.
- `f.TaskScope<P>` has no `push` while `P` is open. Declare the service inline, or annotate its scope as `{ push: (value: P) => void }`.

## Derive types from a machine

`M` is the type of a machine, for example `f.TaskOf<typeof drafts, "save">`. `K` is the name of a state or a group.

| Type                             | Resolves to                                                                                                           |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `f.StateOf<M>`                   | Every state as `{ state, data }`.                                                                                     |
| `f.EventOf<M>`                   | Every event as `{ type, data }`. `f.EventOf<typeof actor>` leaves out `internal` events.                              |
| `f.DataOf<M, K>`                 | Stored data. A group gives the union of its leaves.                                                                   |
| `f.InputOf<M, K>`                | Entry data, before any schema transform. `nest` takes its initial leaf, `group` any of its states.                    |
| `f.ReasonOf<M>`                  | Refusal reasons.                                                                                                      |
| `f.ViewOf<M, K>`                 | The live view. Omit `K` for all states.                                                                               |
| `f.ActorOf<M>`                   | An actor.                                                                                                             |
| `f.TasksOf<M>`, `f.TaskOf<M, N>` | All task services, or one by name. A [resource](activities.md#compensating-resource-cleanup) adds `"<name>.release"`. |

Each subpath exports the types of its own helpers:

| Type                                                                       | Import from             | Resolves to                                                            |
| -------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------- |
| [`OutputOf<M>`](workflows.md#report-a-transition-without-a-caller)         | `@local/fsm/workflow`   | Emitted outputs.                                                       |
| [`WatchesOf<M>`, `WatchOf<M, N>`](activities.md#streams-and-subscriptions) | `@local/fsm/activities` | All watch runners, or one by name.                                     |
| [`ChildOf<M>`](composition.md#share-a-child-across-states)                 | `@local/fsm/compose`    | A child handle, which has no `stop`.                                   |
| [`TreeOf<M>`](composition.md#step-a-child-tree-without-an-actor)           | `@local/fsm/compose`    | The immutable tree that `position(model)` returns.                     |
| [`RegionData<P>`](composition.md#run-regions-that-share-events)            | `@local/fsm/compose`    | The data of a state with regions `P`, such as `{ door: typeof door }`. |

## Use existing state and event types

Inference covers most machines. Pass a contract when your application already declares its states and events, as in [`examples/search.ts`](../examples/search.ts). Each map goes from a name to its data, with `void` for none. A contract can also declare `output`.

```ts
import * as f from "@local/fsm"

type Contract = {
  state: { open: { price: number | null }; sold: { price: number } }
  event: { quote: number; buy: void }
  reason: "no price"
}
const desk = f.machine<Contract>()({
  initial: { state: "open", data: { price: null } },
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

- A bare name stores its data only when the row declares some. Write `ready: f.state<Report>()` rather than `ready: {}`, or use a mapper.
- `internal` reserves events for pure steps and replay: actors leave them out of `send` and reject them in `attempt`. An inferred machine takes it as `f.machine({ initial, states, internal })`, next to [`starts`](#reach-every-state). Tasks, timers, watches, children and joins reserve their own replies.
- On rows with a schema, `event` describes the input and `state` the parsed output.
