# Core API

A machine defines which events each state accepts. Use `f.actor` to own the current state and [run tasks](work.md). Use the machine directly for [pure transitions](#test-transitions-without-an-actor).

## Reject stale clicks

Capture an action when you render a screen. `at(tag)` returns `undefined` if that state is inactive. A captured action belongs to the visit that created it, even when the next screen has the same tag.

```ts
import * as f from "@local/fsm"

const gallery = f.machine("grid", {
  grid: { open: "preview" },
  preview: f.state<{ file: string }>()({ open: "preview", close: "grid" }),
})

const viewer = f.actor(gallery)
viewer.at("grid")!.open({ file: "pier.jpg" })
const pier = viewer.at("preview")!
pier.open({ file: "beach.jpg" })

console.log(pier.close()) // { _tag: "stale" }
console.log(viewer.get()) // { file: "beach.jpg", _tag: "preview" }
viewer.at("preview")!.close()
console.log(viewer.get()) // { _tag: "grid" }
```

Use `actor.attempt(event)` for a message that should go to whichever state is active at delivery. Use [`f.stay`](#edit-fields-and-refuse-actions) when you want to update fields without ending the current visit or revoking its callbacks.

## Test transitions without an actor

Use `next` for a known path and `step` when you already have the state. Both check event availability at compile time. Use `attempt` when an event might be unavailable. None of these starts tasks or timers.

```ts
import * as f from "@local/fsm"

const door = f.machine("locked", {
  locked: { unlock: "closed" },
  closed: { open: "open", lock: "locked" },
  open: { close: "closed" },
})

const opened = door.next.unlock().next.open()
const closed = door.step(opened.state, "close")
console.log(closed.state) // { _tag: "closed" }
console.log(door.attempt(opened.state, "unlock")) // { _tag: "ignored" }
```

## Choose what enters state

Use `f.state<T>()` for trusted data. TypeScript checks the fields that callers must supply, but the runtime cannot infer a list of keys from `T`. A direct transition copies every enumerable own field from the payload, including extra keys on a variable.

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
console.log(editor.next.open(article).state) // { title: "Field notes", revision: 3, _tag: "draft" }
console.log(editor.next.copy(article).state) // { title: "Field notes", _tag: "draft" }
```

| What you need                                | What to use                                                                                           |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Store only the state name                    | A plain row such as `closed: {}`                                                                      |
| Carry a trusted record or primitive          | `f.state<T>()`                                                                                        |
| Select or transform fields on one transition | `f.to(destination, mapper)`                                                                           |
| Validate every transition into a state       | [`f.schema(validator)`](persistence.md#validate-state-fields) with the validator's unknown-key policy |

Use a schema that rejects or removes unknown keys before storing untrusted input. Reserve `_tag` for the state name. Trusted records must be plain objects with enumerable own fields. Wrap built-ins in a record such as `f.state<{ at: Date }>()`. If every field is optional, you can call the action without an argument.

## Carry a single primitive

Use `f.state<T>()` with `string`, `number`, `bigint`, `boolean`, or `null`. Bound actions and direct task results take the primitive itself. Stored states and replay events keep the tagged record `{ _tag, value }`.

```ts
import * as f from "@local/fsm"

const count = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<string>()({
    lookup: f.task({ input: "value", done: "ready", fail: "idle" }),
  }),
  ready: f.state<number>()({}),
})
const lookup: f.TaskOf<typeof count, "lookup"> = async (text) => text.length
const app = f.actor(count, { tasks: { lookup } }).start()
const result = await app.at("idle")!.search("Paris").lookup
if (result._tag === "done") console.log(result.value) // 5
app.stop()
```

A record declared with `f.state<{ value: string }>()` still takes an object argument such as `{ value: "Paris" }`.

## Edit fields and refuse actions

```ts
import * as f from "@local/fsm"

const article = f.state<{ title: string }>()
const review = f.machine(
  { _tag: "draft", title: "" },
  {
    draft: article({
      edit: f.stay((_, { title }: { title: string }) => ({ title })),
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
const view = f.observe(post).get()
console.log(view.can("submit")) // true, the draft has a submit action
console.log(post.can("submit")) // false, the title is empty

const draft = post.at("draft")!
console.log(draft.submit()) // { _tag: "refused", reason: "missing title" }
draft.edit({ title: "Field notes" })
console.log(draft.submit()._tag) // accepted
```

The captured `draft` actions survive `edit` because `f.stay` keeps the visit alive. A refusal also keeps the visit alive and skips subscriber notifications. An accepted `submit` ends the visit.

Use `view.can("submit")` to decide whether to show the action. Use `post.can("submit")` to test whether the current data would allow it. The latter runs the mapper and any destination schema, so keep both pure.

Return every required destination field from a mapper, including unchanged fields on `f.stay`. TypeScript checks extra properties in mapper results and initial states, even for values held in variables.

## Narrow a live view

Outside a UI framework, `f.observe(actor)` returns a source. Call `source.get()` for the current view and `source.subscribe(listener)` to hear about changes. Read the view again after each notification. [Framework hooks](frameworks.md) manage that subscription for you.

- Use `view.send` inside a known state, where TypeScript exposes only that state's events. Use `view.actions` for shared controls such as a toolbar. An unavailable action is `undefined`.
- Use `view.is("uploading")` to narrow state, fields and actions together. A nested group also accepts its prefix or group object, such as `view.is("active")` or `view.is(player.groups.active)`.
- Use `view.hasChild("approval")` before reading a conditional child. The parent can still be in the same state when the child is absent.
- Use [`view.match`](../README.md#connect-a-ui) to cover the remaining states. Pass `{ otherwise: (rest) => ... }` as the second argument for a fallback. A missing handler or one set to `undefined` triggers the fallback. A function that returns `undefined` still counts as a match.

For a plain tagged state, event or output, use `f.match(value, arms)`. Pass a literal to `view.is` or `view.can` for type narrowing. A union of possible names gives a boolean check.

## Use existing state and event types

Use `f.machine<Contract>()({ initial, states, internal })` when your application owns its tagged unions (or builds them with `f.Cases`, as in [`examples/search.ts`](../examples/search.ts)). `Contract` defines `state`, `event`, and optional `output` and `reason`. On schema-backed rows, `event` supplies input and `state` describes parsed output.

For an inferred machine, use `f.machine({ initial, states, internal })` to reserve events for pure steps and replay. Actors hide these events from `at` and reject them in `attempt`. Tasks, timers, watches, children and joins reserve their own reply tags automatically.

## Derive types from a machine

Pass the machine type for `M` (for example, `f.TaskOf<typeof drafts, "save">`).

| Type                                                                                | Resolves to                                                                                                             |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `f.StateOf<M>`                                                                      | Union of all tagged states.                                                                                             |
| `f.EventOf<M>`                                                                      | Union of events (`f.EventOf<typeof actor>` excludes `internal` events).                                                 |
| `f.ReasonOf<M>`, [`OutputOf<M>`](workflows.md#report-a-transition-without-a-caller) | Union of refusal reasons or emitted outputs. Import `OutputOf` from `@local/fsm/output`.                                |
| `f.DataOf<M, K>`                                                                    | Parsed fields, primitive for scalar states, or `void` for a bare row (group names yield the union of leaves).           |
| `f.InputOf<M, K>`                                                                   | Entry fields before schema transforms (group names select the initial leaf).                                            |
| `f.ViewOf<M, K>`                                                                    | Live view of a leaf or group with `send`, `actions`, and declared children (omit `K` for all leaves).                   |
| `f.ActorOf<M>`, `f.ChildOf<M>`                                                      | Root actor or borrowed child handle with visit-bound `at`, `attempt`, and child handles.                                |
| `f.TasksOf<M>`, `f.TaskOf<M, N>`                                                    | All task bindings or one named service, including batch items and resource releases (`"<name>.release"`).               |
| `f.WatchesOf<M>`, `f.WatchOf<M, N>`                                                 | All watch bindings or one named stream runner declared with `f.watch`.                                                  |
| `f.TreeOf<M>`                                                                       | Pure immutable tree position type returned by [`f.position(model)`](composition.md#step-a-child-tree-without-an-actor). |

## Diagnose a missing update

These are synchronous results. A bound action that enters a task state [returns a promise](work.md#read-a-task-outcome), even when the actor queues delivery.

| Result    | Cause                                                                    |
| --------- | ------------------------------------------------------------------------ |
| `ignored` | The state active at delivery has no handler for the event.               |
| `refused` | A mapper returned `f.refuse(reason)`.                                    |
| `stale`   | The visit ended or the child closed. Read a fresh handle from the owner. |
| `queued`  | Another transition is running. Inspect delivery order with `simulate`.   |

- Nested `actor.attempt` targets the state active when its turn arrives; queued visit-bound actions (`at`, `view.send`, `view.actions`) and activity replies re-check their original owner and drop if that owner ended.
- Synchronous chains exceeding `maxSteps` (default `10_000`) throw `f.FeedbackLoop`.
- Direct mapper errors and `f.ValidationError` throw to the caller before commit. Task rejections route to `fail`. Queued errors, worker errors, and observer errors route to `onError` (or rethrow in a microtask if no reporter is provided or if the reporter itself throws, without blocking remaining subscribers, outputs, or entry work).
