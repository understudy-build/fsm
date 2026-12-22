# Core API

A machine defines which events each state accepts. An [actor](../README.md#run-a-search) owns the current state and [runs its tasks](work.md). Its `view` is that state: the name in `state`, the `data`, and one method in `send` for each event the state accepts.

## Edit data and refuse events

Name another state when the event carries the data that it stores. TypeScript takes the event's type from that state. `f.stay()` does the same for the current state. Use a mapper to compute the data or to refuse.

```ts
import * as f from "@local/fsm"

const article = f.state<{ title: string }>()
const review = f.machine(
  "draft",
  { title: "" },
  {
    draft: article({
      edit: f.stay(),
      submit: f.to("pending", (draft) => {
        const title = draft.title.trim()
        if (!title) return f.refuse("missing title")
        return { title }
      }),
    }),
    pending: article({}),
  },
)

const post = f.actor(review)
const { view } = post
if (view.is("draft")) {
  console.log(view.can("submit")) // true, a draft accepts submit
  console.log(post.can("submit")) // false, the title is empty

  console.log(view.send.submit()) // { status: "refused", reason: "missing title" }
}
post.view.send.edit?.({ title: "Field notes" })
console.log(post.view.send.submit?.().status) // accepted
```

- A refusal changes nothing: sends captured before it still work, and subscribers are not notified.
- Use `view.can` to decide whether to show a control and `post.can` to decide whether to enable it. `post.can` runs the mapper and any destination schema, so keep both pure.
- A mapper replaces the data. Return unchanged fields too, and a new object: selectors and restart keys compare by identity. A mapper into a state without data returns nothing.

### Re-enter or stay

An event that keeps the same state name says which of two things it means. `f.stay` updates the data within the current visit. `f.to("editing")` leaves the state and enters it again, which starts a new visit. The bare name would hide that restart, so TypeScript rejects it in the state's own events.

```ts
import * as f from "@local/fsm"

const note = f.machine(
  "editing",
  { text: "" },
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

| What happens to                     | Re-enter (`f.to("editing")`)                                | `f.stay`                                                                                                             |
| ----------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| The type of the event's data        | Comes from the state, or from the mapper if you pass one    | Comes from the state, or from the mapper if you pass one                                                             |
| Sends captured before               | Return `stale`                                              | Still work                                                                                                           |
| Tasks, timers, watches and children | Restart, and a pending task promise resolves as `cancelled` | Continue, unless [their key changes](work.md#choose-when-work-restarts). Any accepted event restarts an `f.debounce` |
| Work declared on a shared group     | Continues, unless its key changes                           | Continues, unless its key changes                                                                                    |
| `kind` on the step                  | `"enter"`                                                   | `"stay"`                                                                                                             |

Use `f.stay` unless work should start over, as in [a debounced edit](timing.md#auto-save-while-the-user-keeps-typing). A group's shared events may name one of its members, because the event usually arrives from another one.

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
  draft: f.state<Article>()({}),
})

const article = { title: "Field notes", revision: 3 }
console.log(editor.next.copy(article).data) // { title: "Field notes" }
// @ts-expect-error Unknown field "revision"
editor.next.open(article)
```

- A direct transition is a bare state name, `f.to(name)` or `f.stay()` without a mapper. The rule covers every send, `attempt`, `can` and `step`, the data a machine or an actor starts with, and the result of a task whose `done` is a bare name.
- On an actor, `attempt` and `can` check an event against every state that stores its data directly, because the current state is known only at run time.
- A type with methods, such as a class or a `ReadonlyMap`, accepts any subtype. A value typed `any` is not checked.
- Inside a generic function, a value of type `T extends Article` may hold more fields. Annotate it as `Article` to pass it.

For untrusted input, declare the row with [`f.schema(validator)`](persistence.md#validate-state-fields). It parses every transition into the state, and the validator decides what happens to unknown keys.

### Reach every state

A state that no event can enter is usually a typo or a leftover, so it fails to compile with `No event leads to "imported"`. The check follows every edge from the initial state: events, task and child results, timers, watches, `f.when` and `f.history`. A pair of states that lead only to each other also fails.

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

`data` can be a record, a string, a list, a `Date`, a `Map` or an instance of your own class. The library stores the value itself, by reference. A state without data is a plain row such as `closed: {}`, and its `data` is `undefined`.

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

When the first state needs data, pass it after the name: `f.machine("draft", { title: "" }, rows)`.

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

- A view is one moment. Read `actor.view` again after each change, or let a [framework hook](frameworks.md) do it. Outside a framework, `f.observe(actor)` returns `get()` and a `subscribe(listener)` that also reports commits in child machines.
- Without `otherwise`, [`view.match`](../README.md#in-react) must cover every state.
- `view.is` and `view.can` narrow for a literal name. A union of names gives a plain boolean.
- `view.is` also accepts a [group](composition.md#share-a-child-across-states), as in `view.is(editor.groups.open)`. Check `view.hasChild("approval")` before reading a [conditional child](composition.md#conditional-and-keyed-children).

## Reject stale clicks

A send belongs to the visit that created it. Once that visit ends, calling it returns `stale`, even when the next screen has the same name.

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

A message from a socket or a queue belongs to no visit. Deliver it to whichever state is active with `actor.attempt("open", { file })`, or `actor.attempt(message)` when its type is known only at run time.

## Match your own unions

`f.match` covers every member of a tagged union you own, such as an output or a service result. `by` names the field that tells the members apart: `by: "state"` works for a machine's own states.

```ts
import * as f from "@local/fsm"

type Payment = { type: "paid"; receipt: string } | { type: "redirect"; url: string }

function next(payment: Payment) {
  return f.match(payment, {
    by: "type",
    match: {
      paid: ({ receipt }) => `Receipt ${receipt}`,
      redirect: ({ url }) => `Continue at ${url}`,
    },
  })
}
console.log(next({ type: "paid", receipt: "R-7" })) // Receipt R-7
```

[A task's `match`](work.md#choose-where-the-result-goes) takes the same `by`.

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
  initial: "open",
  data: { price: null },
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

- `internal` reserves events for pure steps and replay: actors leave them out of `send` and reject them in `attempt`. An inferred machine takes it as `f.machine({ initial, states, internal })`, next to [`starts`](#reach-every-state). Tasks, timers, watches, children and joins reserve their own replies.
- On rows with a schema, `event` describes the input and `state` the parsed output.

## Derive types from a machine

`M` is the type of a machine, for example `f.TaskOf<typeof drafts, "save">`. `K` is the name of a state or a group.

| Type                                                               | Resolves to                                                                                              |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `f.StateOf<M>`                                                     | Every state as `{ state, data }`.                                                                        |
| `f.EventOf<M>`                                                     | Every event as `{ type, data }`. `f.EventOf<typeof actor>` leaves out `internal` events.                 |
| `f.DataOf<M, K>`                                                   | Stored data. A group gives the union of its leaves.                                                      |
| `f.InputOf<M, K>`                                                  | Entry data, before any schema transform. `f.nest` takes its initial leaf, `f.group` any of its states.   |
| `f.ReasonOf<M>`                                                    | Refusal reasons.                                                                                         |
| [`OutputOf<M>`](workflows.md#report-a-transition-without-a-caller) | Emitted outputs. Import it from `@local/fsm/output`.                                                     |
| `f.ViewOf<M, K>`                                                   | The live view. Omit `K` for all states.                                                                  |
| `f.ActorOf<M>`, `f.ChildOf<M>`                                     | An actor, or a child handle, which has no `stop`.                                                        |
| `f.TasksOf<M>`, `f.TaskOf<M, N>`                                   | All task services, or one by name. A resource adds `"<name>.release"`.                                   |
| `f.WatchesOf<M>`, `f.WatchOf<M, N>`                                | All watch runners, or one by name.                                                                       |
| `f.TreeOf<M>`                                                      | The immutable tree returned by [`f.position(model)`](composition.md#step-a-child-tree-without-an-actor). |

## Diagnose a missing update

Read the `status` of the step.

| Status     | Cause                                                                    |
| ---------- | ------------------------------------------------------------------------ |
| `accepted` | The transition committed. The step carries the new `state` and `data`.   |
| `ignored`  | The state active at delivery has no handler for the event.               |
| `refused`  | A mapper returned `f.refuse(reason)`.                                    |
| `stale`    | The visit ended or the child closed. Read a fresh handle from the owner. |
| `queued`   | Another transition is running. Inspect delivery order with `simulate`.   |

- A message queued behind another transition goes to the state active when its turn comes. A queued send or activity reply is dropped if the visit that owns it has ended. If a queued send is refused, only [its task promises](work.md#handle-interruptions) say so.
- An error in a direct mapper, or an `f.ValidationError`, throws to the caller and leaves the state unchanged.
- Errors in queued events, workers and observers go to `onError`. Without one, or if it throws too, the actor rethrows them in a microtask and carries on.
- A failed task, watch, batch or resource takes its `fail` route, which picks the next state, and also reaches `onError`, before the transition. Without `onError` it stays silent, because the machine has handled it. Cancelled work is not a failure. A child without its own `onError` reports to its parent's.
- An endless chain of sends, for example from a subscriber, throws `f.FeedbackLoop` after `maxSteps` synchronous steps (default `10_000`).
