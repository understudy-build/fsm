# @local/fsm

`@local/fsm` is a TypeScript state machine library that keeps late clicks and request replies from changing the wrong state.

## Install and run

The package is unpublished. To try it locally, use Node 24 and pnpm 12 from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm run build
```

Save this as `gallery.mts` in the root and run `node gallery.mts`.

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

A machine defines the transitions. Each actor has its own current state. Opening the second photo starts a new **visit** to `preview`, so the first photo’s close button can no longer dismiss it.

- Use `at(tag)` for a callback tied to a visit. It returns `undefined` when the tag is inactive. Use `send({ _tag: "open", file: "pier.jpg" })` for an event that should target the state active at delivery.
- Read `get()` for the current state. `subscribe(listener)` reports subsequent commits and returns an unsubscribe function. For transitions without background work, you can send immediately.

### Install in a sibling app

After building, run `pnpm pack --pack-destination artifacts` in `fsm-prototype/`. From the sibling app, install the resulting tarball.

```sh
pnpm add ../fsm-prototype/artifacts/local-fsm-0.1.0.tgz
```

The core has no runtime dependencies. Install the framework or validator used by an example only if you need it.

The `examples/` and `tests/` paths refer to the repository checkout. The tarball omits both directories. For snippets with relative imports, copy the matching files from `examples/` and any local modules they import into the same folder as your snippet. Keep the `.js` suffixes for compiled output and update the library imports in the copied files.

| Checkout            | Sibling app          |
| ------------------- | -------------------- |
| `../src/index.js`   | `@local/fsm`         |
| `../src/react.js`   | `@local/fsm/react`   |
| `../src/persist.js` | `@local/fsm/persist` |

| Goal                             | Start here                                                                                                                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Decide which actions are legal   | [Pure transitions](#test-a-transition-without-an-actor) · [Data and refusals](#carry-data-and-refuse-an-action) · [Validation](#validate-state-fields)                                |
| Run work and handle late replies | [Requests](#run-a-request) · [Auto-save](#auto-save-while-the-user-keeps-typing) · [Concurrent tasks](#load-independent-data-together) · [Streams](#manage-streams-and-subscriptions) |
| Connect a UI                     | [Work ownership](#choose-who-owns-the-work) · [Live views](#narrow-a-live-view) · [Adapters](#react-vue-svelte-and-solid)                                                             |
| Compose workflows                | [Nesting and history](#nest-states-under-a-group) · [Child lifetimes](#share-a-child-across-states) · [Joins](#wait-for-several-children)                                             |
| Debug or resume a workflow       | [Missing updates](#diagnose-a-missing-update) · [Verification](#check-that-a-goal-stays-reachable) · [Simulation](#replay-a-schedule) · [Persistence](#restore-a-saved-workflow)      |

## Test a transition without an actor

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

Use `next` for a known path. TypeScript checks that every possible source state handles an event passed to `step`. Use `attempt` when the event may be unavailable. All three run synchronously without starting timers or requests.

## Carry data and refuse an action

When an event targets a row by name, a plain row keeps only `_tag`. A row declared with `f.state<Fields>()` also keeps the event fields.

Use `f.to` to compute fields, reject the action, or emit an output. Use `f.stay` to update fields while keeping the current visit and its bound actions.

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
        return f.emit({ title }, { _tag: "notify", title })
      }),
    }),
    pending: article({}),
  },
)

const post = f.actor(review, {
  onOutput: { notify: ({ title }) => console.log("Review requested for", title) },
})
console.log(post.send("submit")) // { _tag: "refused", reason: "missing title" }
const draft = post.at("draft")!
draft.edit({ title: "Field notes" })
draft.submit() // Review requested for Field notes
```

A refusal leaves the state unchanged. If a machine can emit, the actor requires `onOutput`. It delivers each output in order after subscribers have seen the new state. Keep mappers pure because `actor.can(event)` runs them too.

| Destination                                              | Which fields survive                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Plain row such as `closed: {}`                           | Only the destination `_tag`.                                                                |
| `f.state<Fields>()`                                      | Every enumerable own field, including extra keys on a variable. TypeScript erases `Fields`. |
| `f.state(({ title }: { title: string }) => ({ title }))` | Only the fields the projector returns.                                                      |
| [`f.schema(fields)`](#validate-state-fields)             | The validator’s parsed output.                                                              |

`f.to` and `f.stay` return the complete set of fields. Omitted fields disappear. The machine writes `_tag` last. A row with only optional fields accepts an action with no argument.

## Run a request

Start the actor when it owns a request. Each entry to `loading` aborts the previous request, and the actor discards late replies even if the service ignores cancellation.

```ts
import * as f from "@local/fsm"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<{ city: string }>()({
    search: "loading",
    lookup: f.task({ input: "city", done: "ready", fail: "failed" }),
  }),
  ready: f.state<{ place: string }>()({ search: "loading" }),
  failed: { search: "loading" },
})

const app = f
  .actor(search, {
    tasks: { lookup: async (city) => ({ place: city.toUpperCase() }) },
  })
  .start()
app.at("idle")?.search({ city: "Paris" })
app.at("loading")?.search({ city: "Lyon" })
console.log(await f.waitFor(app, "ready")) // { place: "LYON", _tag: "ready" }
app.stop()
```

Pass the service’s `signal` to cancellable I/O such as `fetch`. Aborting a request cannot undo a server commit.

| Task option                   | What the service receives | When a `stay` restarts it             |
| ----------------------------- | ------------------------- | ------------------------------------- |
| No `input` or `key`           | The full state at entry   | Never                                 |
| `input: "city"`               | The selected field        | When the field changes by `Object.is` |
| `input` and an explicit `key` | The selected field        | When the key changes                  |

With `done: "ready"` and a trusted `f.state<Fields>()` destination, the service resolves to `Fields`. A plain row defaults to `void`. A bare projector or schema on a task or timer reads the latest source state. To use the result explicitly, write `f.task<string>()({ done: f.to("ready", (_, place) => ({ place })), fail: "failed" })`. Thrown errors and rejected promises reach `fail` as `unknown`.

### Wait for a state

`f.waitFor(app, "ready")` resolves immediately if the actor is already there. Otherwise it observes each commit, including a state that another queued event immediately leaves. Waiting never starts work. Use `start()` to keep work running until `stop()`, or let the [first subscriber start it](#choose-who-owns-the-work).

Pass `{ tag: "ready", signal }` to cancel just the wait. Aborting rejects with `signal.reason`. Stopping the actor rejects pending waits with `f.Stopped`. A wait on a [child](#return-a-child-result-to-its-parent) belongs to that child instance.

### Carry a single value

Use `f.value<T>()` for a single `string`, `number`, `boolean`, or `null`. Bound methods and bare task results take the primitive directly, while stored states and replay events keep a tagged `{ _tag, value }` record.

```ts
import * as f from "@local/fsm"

const count = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.value<string>()({
    lookup: f.task({ input: "value", done: "ready", fail: "idle" }),
  }),
  ready: f.value<number>()({}),
})
const lookup: f.TaskOf<typeof count, "lookup"> = async (text) => text.length
const app = f.actor(count, { tasks: { lookup } }).start()
app.at("idle")!.search("Paris") // sends { _tag: "search", value: "Paris" }
console.log((await f.waitFor(app, "ready")).value) // 5
app.stop()
```

`f.value` provides no runtime validation. Decode untrusted input before dispatch.

## Validate state fields

Use `f.schema` when an action accepts untrusted fields. It takes a synchronous [Standard Schema v1](https://standardschema.dev/schema) validator. This example uses Zod 4 (`pnpm add zod@4`).

```ts
import * as f from "@local/fsm"
import { z } from "zod"

const quantity = z.strictObject({
  units: z.string().regex(/^\d+$/).transform(Number),
  gift: z.boolean().default(false),
})

const cart = f.machine("empty", {
  empty: { add: "filled" },
  filled: f.schema(quantity)({ clear: "empty" }),
})

const added = cart.next.add({ units: "3" })
console.log(added.state) // { units: 3, gift: false, _tag: "filled" }

const basket = f.actor(cart)
try {
  basket.at("empty")?.add({ units: "many" })
} catch (error) {
  if (!(error instanceof f.ValidationError)) throw error
  console.log(error.issues[0]?.path) // ["units"]
}
console.log(basket.get()) // { _tag: "empty" }
```

Callers pass the schema input. State readers, guards and tasks see the parsed output. Return a plain record with enumerable fields and no `_tag`. The schema controls extra keys.

- A bare public transition strips the event tag before parsing. A mapper supplies the schema input directly. Refused and skipped branches bypass the destination parser.
- `f.ValidationError` preserves the validator’s issues and paths. A failed parse leaves state and subscribers untouched. [Queued errors](#diagnose-a-missing-update) go to `onError`.
- `can`, replay and verification can all run the parser. Keep it pure. Returning a promise throws `TypeError`. For async checks, use [`persist.decode`](#restore-a-saved-workflow) before dispatch.
- Initial states and restored snapshots must already contain the parsed output. Avoid transforming the same fields twice.

## Match finite results and set a deadline

Use `match` for an exhaustive string or tagged result union. Here the ten-second deadline changes the payment state. The one-second timeout only limits how long the caller waits.

```ts
import * as f from "@local/fsm"

const invoice = f.state(({ invoice }: { invoice: string }) => ({ invoice }))
const charge = f.task<"paid" | "challenged">()
const payment = f.machine("idle", {
  idle: { pay: "paying" },
  paying: invoice({
    cancel: "idle",
    deadline: f.after(10_000, "expired"),
    pay: charge({
      input: "invoice",
      match: { paid: "paid", challenged: "confirming" },
      fail: "failed",
    }),
  }),
  confirming: invoice({ cancel: "idle" }),
  paid: invoice({}),
  failed: invoice({}),
  expired: invoice({}),
})

const checkout = f.actor(payment, {
  tasks: {
    async pay(invoice, { signal }) {
      signal.throwIfAborted()
      return invoice === "inv-42" ? "challenged" : "paid"
    },
  },
})

try {
  checkout.start()
  checkout.at("idle")?.pay({ invoice: "inv-42" })
  const pending = await f.waitFor(checkout, { tag: "confirming", signal: AbortSignal.timeout(1_000) })
  console.log(pending.invoice) // inv-42
} finally {
  checkout.stop()
}
```

A task and a public event can share a name on different rows. `examples/payment.ts` uses `pay` for both. The machine reserves `pay.done`, `pay.fail` and `deadline.after` for replay. A live actor rejects attempts to send these events directly.

## Auto-save while the user keeps typing

Re-entering `editing` resets the debounce timer, while `f.stay` in `saving` keeps an in-flight write alive and retains only the latest unsaved text.

```mermaid
sequenceDiagram
    participant Editor
    participant Drafts as Draft actor
    participant Server
    Editor->>Drafts: Edit A
    Note over Drafts: 1.5 seconds without edits
    Drafts->>Server: PUT A
    Editor->>Drafts: Edit B, then C
    alt A saved
        Server-->>Drafts: 200 OK
        Drafts->>Server: PUT C
    else A failed
        Server-->>Drafts: 503 Unavailable
        Drafts-->>Editor: failed with draft C
        Editor->>Drafts: Retry
        Drafts->>Server: PUT C
    end
```

Save the next two snippets together as `auto-save.ts` and `auto-save-http.ts`. They use Valibot (`pnpm add valibot`). For later snippets with relative imports, use the [sibling app instructions](#install-in-a-sibling-app).

### Define the draft in `auto-save.ts`

```ts
import * as v from "valibot"
import * as f from "@local/fsm"

const fields = v.object({ draft: v.string() })
const draft = f.schema(fields)
const saving = f.schema(v.object({ current: v.string(), queued: v.exactOptional(v.string()) }))
const save = draft.to("saving", ({ draft }) => ({ current: draft }))

export const drafts = f.machine("idle", {
  idle: { edit: "editing" },
  editing: draft({ edit: "editing", debounce: f.after(1_500, save) }),
  saving: saving({
    edit: f.stay(({ current }, { draft }: v.InferInput<typeof fields>) => ({ current, queued: draft })),
    save: f.task({
      onUnsubscribe: "finish",
      done: [
        f.to("saving", ({ queued }) => (queued === undefined ? f.skip : { current: queued })),
        "idle",
      ],
      fail: f.to("failed", ({ current, queued }) => ({ draft: queued ?? current })),
    }),
  }),
  failed: draft({ edit: "editing", retry: save }),
})
```

- Annotating the `f.stay` event parameter with `v.InferInput<typeof fields>` keeps `edit`'s input type aligned with `idle` and `editing`.
- Only `f.skip` tries the next branch. The final branch must decide. Check `queued === undefined` so clearing the editor (`""`) still saves.

### Bind the write in `auto-save-http.ts`

`fetch` resolves on HTTP errors. Throw on a non-2xx response so the machine takes the `fail` branch.

```ts
import type * as f from "@local/fsm"
import type { drafts } from "./auto-save.js"

export function draftWork(id: string): f.TasksOf<typeof drafts> {
  return {
    async save({ current }, { signal }) {
      const response = await fetch(`/api/documents/${encodeURIComponent(id)}/draft`, {
        method: "PUT",
        body: current,
        signal,
      })
      if (!response.ok) throw new Error(`Save failed (HTTP ${response.status})`)
    },
  }
}
```

Run `pnpm run demo` and open `artifacts/autosave.html` to test retries, delays, and cancellation offline.

## Choose who owns the work

Use `useMachine` when a component owns the workflow. Define the machine outside the component so its identity stays stable across renders.

```tsx
import { useMachine } from "@local/fsm/react"
import { drafts } from "./auto-save.js"
import { draftWork } from "./auto-save-http.js"

export function DraftEditor({ id }: { id: string }) {
  const { state, actions } = useMachine(drafts, { key: id, tasks: draftWork(id) })
  const { edit, retry } = actions
  return (
    <>
      <textarea
        key={id}
        aria-label="Draft"
        onChange={(event) => edit({ draft: event.currentTarget.value })}
      />
      <output>{state._tag}</output>
      {retry && (
        <button type="button" onClick={() => retry()}>
          Retry
        </button>
      )}
    </>
  )
}
```

Changing the machine or `options.key` stops the previous actor. For a given key, keep worker registrations, child names and the choice of keyed or unkeyed work fixed. React uses callbacks from the latest committed render.

Use `useActor` when a document or store owns the actor across component mounts, and call `session.stop()` when that owner closes.

```tsx
import * as f from "@local/fsm"
import { useActor } from "@local/fsm/react"
import { drafts } from "./auto-save.js"
import { draftWork } from "./auto-save-http.js"

type Session = f.ActorOf<typeof drafts>

export function openDocument(id: string): Session {
  return f.actor(drafts, { tasks: draftWork(id) }).start()
}

export function SaveStatus({ session }: { session: Session }) {
  const status = useActor(session, (state) => state._tag)
  return <output>{status}</output>
}
```

The choice of owner matters when the last reader unmounts during a write. Here A is in flight and C is queued.

| Owner                                      | After the last reader leaves                                                       |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| `useMachine(drafts, …)`                    | Aborts A and discards C.                                                           |
| `useActor(session)` without `start()`      | Finishes A (`onUnsubscribe: "finish"`), then waits for a reader before starting C. |
| `useActor(session)` with `session.start()` | Finishes A and immediately starts C on success, even with no readers.              |

A shared actor starts work on its first subscription. Removing the last subscriber pauses ordinary work and preserves the visit. `stop()` aborts even finishing tasks, clears listeners and revokes captured actions. The last state survives for a later restart. See `examples/auto-save-react.tsx` for restoring text on remount.

React starts component-owned work only after a committed subscription. Strict Mode can replay that subscription without duplicating requests. Server and discarded renders start no work. Hiding an `<Activity>` stops work if no subscription returns before the next microtask. Showing it again starts fresh work at the last parent state.

### Narrow a live view

`view.is("uploading")` narrows the state, fields, actions and children together. `view.can("cancel")` narrows to rows with a public `cancel` action. It checks method presence only, so a guard can still refuse the action. Checking `view.actions.cancel` directly narrows only the method.

```tsx
import * as f from "@local/fsm"
import { useMachine } from "@local/fsm/react"

const upload = f.machine("idle", {
  idle: { start: "uploading" },
  uploading: f.state<{ file: string }>()({
    cancel: "idle",
    send: f.task({ input: "file", done: "success", fail: "failed" }),
  }),
  failed: { retry: "uploading" },
  success: {},
})

export function Upload({ file, send }: { file: string; send: f.TasksOf<typeof upload>["send"] }) {
  const view = useMachine(upload, { tasks: { send } })
  return view.match({
    idle: ({ actions }) => <button onClick={() => actions.start({ file })}>Upload</button>,
    uploading: ({ state, actions }) => (
      <button onClick={() => actions.cancel()}>Cancel {state.file}</button>
    ),
    failed: ({ actions }) => <button onClick={() => actions.retry({ file })}>Retry</button>,
    success: () => <output>Uploaded</output>,
  })
}
```

`view.match` requires a handler for each remaining state. For a partial match, pass `{ otherwise: (rest) => … }` as the second argument. TypeScript narrows `rest` to the unhandled states. An absent or `undefined` arm uses the fallback. A handler that returns `undefined` completes the match. For plain tagged values, use `f.match(value, arms)`.

### React, Vue, Svelte, and Solid

Install the framework you use alongside `@local/fsm`. Each adapter exports `useMachine` and `useActor`. Both expose live views of declared children at every depth, refreshing the view when a child commits even if the parent state stays unchanged. Named manual slots appear on their owning `useMachine` view. Pass a selector to `useActor` to subscribe to a derived value instead.

| Import from                  | Read the view                                  | Call an action                           |
| ---------------------------- | ---------------------------------------------- | ---------------------------------------- |
| `@local/fsm/react`           | `editor`                                       | `editor.actions.edit({ draft })`         |
| `@local/fsm/vue`             | `editor.value` in setup, `editor` in templates | `editor.value.actions.edit({ draft })`   |
| `@local/fsm/svelte`          | `editor.current`                               | `editor.current.actions.edit({ draft })` |
| `@local/fsm/solid` (Solid 2) | `editor()`                                     | `editor().actions.edit({ draft })`       |

React creates a new memo for each inline `useActor` selector so it can capture props. Wrap expensive selectors in `useCallback`. Svelte caches selections by state object identity.

Vue connects on `onMounted` inside a component and immediately inside a standalone `effectScope()`. Solid connects in `onSettled`.

## Nest states under a group

Use `f.nest(initial, states)(common)` to share events, tasks, timers, children, or joins across nested states, and `f.history(group)` to return to the last exited leaf (see `examples/player.ts`).

```ts
import * as f from "@local/fsm"

const player = f.machine("paused", {
  paused: { play: "active", resume: f.history("active") },
  active: f.nest("buffering", {
    buffering: { ready: "playing", timeout: f.after(4000, "failed") },
    playing: { wait: "buffering", seek: "seeking" },
    seeking: { ready: "playing", wait: "buffering" },
  })({ pause: "paused", finish: "ended", error: "failed" }),
  ended: { replay: "active" },
  failed: { retry: "active" },
})

const paused = player.next.play().next.ready().next.pause()
console.log(paused.next.resume().state._tag) // active.playing
console.log(paused.next.play().state._tag) // active.buffering

export function describe(view: f.ViewOf<typeof player>) {
  if (view.is(player.groups.active)) {
    return view.match({
      "active.buffering": () => "Loading",
      "active.playing": () => "Playing",
      "active.seeking": () => "Seeking",
    })
  }
  return view.match(
    { paused: () => "Paused" },
    {
      otherwise: ({ state }) => state._tag, // "ended" | "failed"
    },
  )
}
```

- Nested groups require inferred tables (`f.machine(initial, rows)`). A group can start in another group. Target names resolve from the declaring scope outward. Use the full dotted path to target a leaf in another group. Dots separate path segments in nested tables (flat tables still allow literal dots).
- A leaf handles an event before its parent, and a refusal consumes the event. Inherited transitions resolve in the parent's scope. Activity names (tasks, timers, batches, resources, children, joins, `when` rules) must be unique along a path. Conflicts throw at machine construction.
- Entering a leaf starts a new leaf visit even when its tag is unchanged. Parent work and children stay alive across sibling transitions and stop when exiting the group (tasks still restart when their input key changes).
- Use `player.groups.active.matches(state)` for plain state values or `view.is(player.groups.active)` for live views. Runtime tags, replay traces, `view.match` arms, graph edges, and snapshots all use full leaf paths. Mappers declared on a parent see the common fields across its leaves and a `string` tag.
- `f.history("active")` restores the last exited leaf and its stored fields (falling back to the initial leaf before the first exit, with the initial leaf's input type). History starts fresh work without resuming expired timers or exited children. When persisting a history-enabled machine, validate the optional `_history` record in the snapshot schema (see `tests/hierarchy.test.ts`).

## Share a child across states

Declare a child with `f.child` where its lifetime belongs. In `examples/editor.ts`, `writing` and `preview` share one `draft` child through a flat `f.group`, and the parent actor binds the save service once.

```ts
import * as f from "@local/fsm"
import { drafts } from "./auto-save.js"

const open = f.group(
  { writing: { preview: "preview" }, preview: { resume: "writing" } },
  { draft: f.child(drafts), close: "closed" },
)
const editor = f.machine("writing", {
  ...open.states,
  closed: { reopen: "writing" },
})

const screen = f
  .actor(editor, {
    children: { draft: { tasks: { save: async ({ current }) => console.log(current) } } },
  })
  .start()

const draft = screen.children.draft!
draft.at("idle")!.edit({ draft: "Field notes" })
screen.send("preview")
console.log(screen.children.draft === draft) // true
screen.send("close")
console.log(screen.children.draft) // undefined
screen.send("reopen")
console.log(draft.send({ _tag: "edit", draft: "late" })) // { _tag: "stale" }
screen.stop()
```

Children inherit the parent’s clock. Switching tabs keeps the draft’s timer and pending write alive. Leaving the group cancels both. After reopening, read `screen.children.draft` again to get the new instance.

Only the parent controls startup and shutdown. A closed handle still exposes its last state through `get()`. Its `at(tag)` returns `undefined` and `can(event)` returns `false`. Both `send` and previously captured actions return `{ _tag: "stale" }`.

## Return a child result to its parent

Use `done` to map a child state to a parent destination. Register `f.waitFor` before triggering completion because the child can close during the same call.

```ts
import * as f from "@local/fsm"

const price = f.state(({ amount }: { amount: number }) => ({ amount }))
const approval = f.machine("asking", {
  asking: { approve: "approved", reject: "denied" },
  approved: price({}),
  denied: {},
})

const checkout = f.machine("review", {
  review: {
    approval: f.child(approval, { done: { approved: "paid", denied: "closed" } }),
    cancel: "closed",
  },
  paid: price({}),
  closed: { retry: "review" },
})

const order = f.actor(checkout).start()
const review = order.children.approval!
const approved = f.waitFor(review, "approved")
review.at("asking")!.approve({ amount: 42 })
console.log((await approved).amount) // 42
console.log(order.get()) // { amount: 42, _tag: "paid" }
order.stop()
```

The wait sees the committed `approved` state. The child delivers its final outputs, closes before starting work in that state, then queues `approval.done.approved` for the parent. Pending waits for other states and new waits on the closed handle reject with `f.Stopped`. None follow a replacement.

Use a projector or `f.schema` to keep child fields in the parent. A plain row discards them. Leaving `review` discards queued replies from that visit. See `examples/checkout.ts`.

| Parent action                                | What happens to the child                                                                                       |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Re-enter a single owning row                 | Start a new child, even on self-entry.                                                                          |
| Switch rows inside a shared group            | Keep the same child. A completed child stays absent until the next group visit.                                 |
| Remove the last subscriber without `start()` | Revoke handles and save child states and partial joins. Resubscribing creates fresh handles at those positions. |
| Call `stop()`                                | Discard child positions. Restarting creates fresh children at the parent’s last state.                          |

Nest service bindings to match the child tree, as in `children: { document: { children: { draft: { tasks } } } }`. The actor checks names and required services even for inactive rows.

## Wait for several children

Use `f.join` to run a fixed set of children concurrently and transition once every member reaches its selected state (see `examples/socket.ts`).

```ts
import * as f from "@local/fsm"

const side = f.machine("open", {
  open: { finish: "closed" },
  closed: f.state(({ bytes }: { bytes: number }) => ({ bytes }))({}),
})
const socket = f.machine("connected", {
  connected: {
    io: f.join({ reader: [side, "closed"], writer: [side, "closed"] }, "released"),
    cancel: "cancelled",
  },
  released: {},
  cancelled: {},
})

const app = f.actor(socket).start()
app.children.reader!.send({ _tag: "finish", bytes: 3 })
console.log(app.children.reader) // undefined
app.children.writer!.send({ _tag: "finish", bytes: 5 })
console.log(app.get()) // { _tag: "released" }
app.stop()
```

The final member completion queues one private `io.done` reply carrying the tagged final states keyed by member name (`{ reader, writer }`) for a destination projector or schema. Join names must stay distinct from task names because both reserve `<name>.done`. Bind child services under the member names (`reader`, `writer`). Leaving the owning row or group cancels unfinished members and drops partial results.

## Read a child from `useMachine`

Use the [shared draft editor](#share-a-child-across-states) and `children` bindings across React, Vue, Solid, and Svelte. Each declared child publishes `{ state, actions }` (and its own `children`) under its row name. React reads task and output callbacks from the latest committed render without restarting in-flight work.

```tsx
import { useMachine } from "@local/fsm/react"
import { draftWork } from "./auto-save-http.js"
import { editor } from "./editor.js"

export function Editor({ id }: { id: string }) {
  const { state, actions, children } = useMachine(editor, {
    key: id,
    children: { draft: { tasks: draftWork(id) } },
  })
  const { preview, resume, close, reopen } = actions
  const draft = children.draft
  if (reopen) return <button onClick={() => reopen()}>Reopen</button>
  if (!draft) return null

  const { edit, retry } = draft.actions
  return (
    <>
      <textarea
        key={id}
        aria-label="Draft"
        readOnly={state._tag === "preview"}
        onChange={(event) => edit({ draft: event.currentTarget.value })}
      />
      <output>{draft.state._tag}</output>
      {retry && <button onClick={() => retry()}>Retry</button>}
      {preview && <button onClick={() => preview()}>Preview</button>}
      {resume && <button onClick={() => resume()}>Write</button>}
      {close && <button onClick={() => close()}>Close</button>}
    </>
  )
}
```

`children.draft` is `undefined` before mount (including SSR) and after the child stops. Re-entering `open` starts a fresh child and invalidates actions captured from the old one. See `examples/editor-react.tsx` for preserving textarea text across preview toggles.

## Load independent data together

In `examples/account.ts`, changing teams must replace the permissions request while preserving the profile and original deadline. Use [`simulate`](#replay-a-schedule) to deliver the old response after the switch.

```ts
import { simulate } from "@local/fsm/verify"
import { account } from "./account.js"

const page = simulate(account)
page.send({ _tag: "load", user: "Ada", team: "A" })
const old = page.job("permissions")
page.job("profile").resolve({ name: "Ada" })
page.advance(500)
page.send({ _tag: "switchTeam", team: "B" })
console.log(old.resolve(["write"])) // false
page.job("permissions").resolve(["read"])
console.log(page.get()) // ready with Ada's profile and read access
```

`input: "team"` makes the team the [restart key](#run-a-request). Missing optional fields select `undefined`. Use `key: () => 0` to keep a selected write in flight across edits. A completed task stays spent until its key changes, its owner exits, or the actor stops.

Object keys compare by reference after parsing. If a `stay` keeps a plain record or array and a schema clones it without changing its data, the machine can reuse the original reference. Passing a replacement object restarts the task. Use `input: "query", key: ({ query }) => query.city` to compare only the city.

### Use absolute deadlines and debounce

| Timer                  | When it fires                            | What resets it during a `stay`                        |
| ---------------------- | ---------------------------------------- | ----------------------------------------------------- |
| `f.after(ms, next)`    | After a delay from entry                 | Only a changed key with `f.after(ms, { key, next })`  |
| `f.deadline(at, next)` | At the timestamp returned by `at(state)` | A changed timestamp                                   |
| `f.debounce(ms, next)` | After a quiet period                     | Any accepted public input, even with identical fields |

Use finite, nonnegative milliseconds. Actors use `Date.now()` for absolute time. A custom `clock` supplies `schedule` and can override `now`. The simulator starts at `0`.

```ts
import * as f from "@local/fsm"
import { simulate } from "@local/fsm/verify"

const quote = f.machine("idle", {
  idle: { open: "editing" },
  editing: f.state<{ expires: number; text: string }>()({
    edit: f.stay(({ expires }, { text }: { text: string }) => ({ expires, text })),
    expire: f.deadline(({ expires }) => expires, "closed"),
    submit: f.debounce(300, "sent"),
  }),
  closed: {},
  sent: {},
})
const page = simulate(quote)
page.send({ _tag: "open", expires: 400, text: "A" })
page.advance(250)
page.send({ _tag: "edit", text: "A" })
page.advance(150)
console.log(page.get()._tag) // closed
```

The actor checks work keys before committing. An invalid deadline (`RangeError`) or duplicate batch ID (`TypeError`) leaves current work intact.

An overdue deadline fires on the next clock turn, including `advance(0)`. Private replies leave a debounce alone. Resuming after a pause starts a fresh delay for relative timers and recalculates the time left until an absolute deadline.

## Settle a batch and follow automatic transitions

Use `f.batch` to run one task service per distinct ID concurrently and collect results in selection order, and `f.when` to take automatic transitions before publishing a state.

```ts
import * as f from "@local/fsm"
import { simulate } from "@local/fsm/verify"

const build = f.machine("testing", {
  testing: {
    check: f.batch<number>()(["unit", "api"], {
      done: f.to("review", (_, counts) => ({ counts })),
      fail: f.to("failed", (_, { id }) => ({ id })),
    }),
  },
  review: f.state<{ counts: readonly f.Item<string, number>[] }>()({
    pass: f.when(({ counts }) => counts.every((item) => item.value === 0), "passed"),
    retry: "testing",
  }),
  failed: f.state<{ id: string }>()({ retry: "testing" }),
  passed: {},
})
const run = simulate(build)
run.job("check", "api").resolve(0)
run.job("check", "unit").resolve(0)
console.log(run.get()._tag) // passed
```

Bind `tasks.check` as `(id, { id, signal }) => Promise<number>`. IDs must be distinct strings or safe integers. The first rejection aborts siblings and sends `{ id, cause }` to `fail`. Success returns `readonly f.Item<K, V>[]` in selection order, including `[]` for an empty batch.

To read IDs from state, use `f.batch<number>()("ids", …)`. A change in the IDs or their order replaces the batch. For computed IDs, use the callback form below so TypeScript infers the ID type before checking result mappers.

```ts
import * as f from "@local/fsm"

type Job = { id: "unit" | "api"; enabled: boolean }
const checks = f.machine("idle", {
  idle: { run: "testing" },
  testing: f.state<{ jobs: readonly Job[] }>()({
    check: f.batch<number>()(
      ({ jobs }) => jobs.filter((job) => job.enabled).map((job) => job.id),
      ({ to }) => ({
        done: to("done", (_, items) => ({ total: items.reduce((n, item) => n + item.value, 0) })),
        fail: to("failed", (_, { id }) => ({ id })),
      }),
    ),
  }),
  done: f.state<{ total: number }>()({}),
  failed: f.state<{ id: Job["id"] }>()({}),
})
```

`f.when` tries rules in declaration order. The first accepted rule moves to the next state, where evaluation repeats. Refusals let the next rule try and stay out of `f.ReasonOf`. Only the settled state starts work. The actor delivers outputs in transition order, including initial outputs on first activation.

A repeated state with no data triggers `RangeError` before commit, even when the machine tracks history. States with data can repeat up to the limit of 1,000 automatic transitions per input. Verification records intermediate edges under the triggering event, or an empty trace at startup.

## Release a resource on exit

Use `f.resource<Receipt>()` when an acquired receipt must be released whenever its owning visit ends, its key changes, or the actor pauses or stops.

```ts
import * as f from "@local/fsm"
import { simulate } from "@local/fsm/verify"

const booking = f.machine("idle", {
  idle: { book: "open" },
  open: f.state<{ room: string; receipt?: string }>()({
    close: "idle",
    reserve: f.resource<string>()({
      input: "room",
      done: f.stay(({ room }, receipt) => ({ room, receipt })),
      fail: "idle",
    }),
  }),
})
const visit = simulate(booking)
visit.send({ _tag: "book", room: "A" })
const pending = visit.job("reserve")
visit.send("close")
pending.resolve("receipt-1")
const release = visit.job("reserve.release")
console.log(release.input) // receipt-1
release.resolve()
```

Bind acquisition as `tasks.reserve` and release as `tasks["reserve.release"]`. Keep the receipt with `f.stay`. Exiting, changing the key, pausing or stopping aborts acquisition and releases any receipt. Late receipts go straight to release with an independent `AbortSignal`.

A saved receipt can outlive the resource. Resuming starts a fresh acquisition. A failed release reaches `onError` as `f.ReleaseFailed` with `resource`, `receipt`, `cause` and a single-use `retry()`. Persist recovery data separately if a retry must survive a reload.

## Install a manual child slot

Use `f.slot` when a child needs a dynamic initializer (`initial`), a per-key lifetime, or completion mapped to a parent **event** (for example, `done: { approved: ({ amount }) => ({ _tag: "apply", amount }) }`) instead of a row destination.

Bind services on the slot: `const save = f.slot(drafts, { as: "draft", tasks: draftWork(id) })`. Look up a live child with `save.get(parent)` or `game.get(parent, id)` and pass it to `useActor`. The lookup returns `undefined` while inactive. A live handle exposes nested declared children through `.children`. See `tests/child.test.ts`.

| Installation                                                          | Child lifetime                         | View access               |
| --------------------------------------------------------------------- | -------------------------------------- | ------------------------- |
| `work: f.on({ writing: save })`                                       | One visit to `writing`                 | `children.draft`          |
| `watch: f.across([{ from: open.tags, run: save }])`                   | Across `writing` and `preview`         | `children.draft`          |
| `each: f.keyed({ keys: s => s.games, run: game })` with `as: "games"` | One child per continuously present key | `children.games?.get(id)` |

Give concurrent views distinct `as` names. Omit `as` for background slots that only report a result.

## Manage streams and subscriptions

Use `f.task` for one-shot promises. For progress events, streams, or subscriptions, bind a manual worker with `work: f.on({ loading: run })`. It receives `(entryState, { signal, get, send, after })` and can return a cleanup function, a reply event, or a promise resolving to either. Call `get()` to read fields updated by `f.stay`. Pass `{ key: (state) => ..., run }` inside `f.on` or `f.across` to restart the worker when its key changes.

| Lifetime                            | Example                                                                                                         |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| One request reporting progress      | `examples/search.ts` marks worker replies `internal` so external callers cannot send them.                      |
| Connection shared across states     | `tests/actor.test.ts` uses `watch: f.across([...])` with a state list in `from` and optional `key` replacement. |
| Subscription per visible item       | `examples/scoreboards.ts` uses `each: f.keyed(...)`. Removing and re-adding an ID revokes the old feed.         |
| Queued edits behind an active write | `examples/documents.ts` separates debounce and write lifetimes.                                                 |

## Use existing state and event types

Use `f.machine<Contract>()({ initial, states, internal })` when your application already owns tagged unions (or builds them with `f.Cases`), as in `examples/search.ts`. The contract defines `state`, `event`, and optional `output` and `reason`. For schema-backed rows, the event contract supplies input and the state contract describes output.

The object form `f.machine({ initial, states, internal })` also works for inferred machines that need `internal` worker events. Events listed in `internal` stay hidden from `actor.send` and `actor.at` while remaining valid in `step`, `attempt`, and replay. Tasks, timers, children, and joins reserve their own reply tags automatically. Use `f.match(state, arms)` for exhaustive branching on any tagged state, event, or output.

## Derive types from a machine

Use the machine’s type for `M`. For example, `f.TaskOf<typeof drafts, "save">` derives the save service signature.

| Type                             | Meaning                                                                                                                |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `f.StateOf<M>`                   | Union of all tagged states.                                                                                            |
| `f.EventOf<M>`                   | Union of events (`f.EventOf<typeof actor>` excludes `internal` events).                                                |
| `f.ReasonOf<M>`, `f.OutputOf<M>` | Union of refusal reasons or emitted outputs.                                                                           |
| `f.DataOf<M, K>`                 | Stored fields after parsing, a primitive for `f.value`, or `void` for a bare row. A group selects the union of leaves. |
| `f.InputOf<M, K>`                | Entry fields before schema transforms. A group selects its initial leaf.                                               |
| `f.ViewOf<M, K>`                 | Live view of a leaf or group with public actions and declared children. Omit `K` for all leaves.                       |
| `f.ActorOf<M>`, `f.ChildOf<M>`   | Root actor or borrowed child handle with public events and child handles.                                              |
| `f.TasksOf<M>`, `f.TaskOf<M, N>` | All task bindings or one named service, including batch items and resource releases (`"<name>.release"`).              |
| `f.WatchOf<M, K>`                | `run` signature for an `f.across` watch over a leaf, group, or union of leaves.                                        |

## Diagnose a missing update

| Result    | What to check                                                                         |
| --------- | ------------------------------------------------------------------------------------- |
| `ignored` | The state at delivery has no handler for this event.                                  |
| `refused` | A mapper rejected the action. Inspect `reason`.                                       |
| `stale`   | The captured action’s visit ended or the child closed. Read the current handle again. |
| `queued`  | Another event is in progress. Use `onStep` to see which events reach the machine.     |

A nested `actor.send` targets the state active when its turn arrives. The actor rechecks a queued bound action or worker reply against its original owner and drops it if that owner has gone away. A synchronous chain exceeding `maxSteps` (default `10_000`) throws `f.FeedbackLoop`.

A direct mapper exception or `f.ValidationError` reaches the caller before commit. Task rejections take the task’s `fail` branch. Other worker errors, queued exceptions and observer errors go to `onError`. If the reporter throws, the actor continues notifying subscribers, delivering outputs and starting work, then rethrows the reporter error in a microtask. Without a reporter it rethrows the original error in a microtask.

## Check that a goal stays reachable

Use `verify` to find a reachable state with no path to a goal under the supplied event samples. A path to the goal says nothing about whether a user will take it.

```ts
import * as f from "@local/fsm"
import * as check from "@local/fsm/verify"

const review = f.machine("draft", {
  draft: { submit: "pending" },
  pending: { approve: "published", reject: "draft", archive: "archived" },
  archived: {},
  published: {},
})

const result = check.verify(review, { goal: (state) => state._tag === "published" })
if (result._tag === "stranded") {
  const steps = check.replay(review, result.trace)
  console.log(steps.map(({ event }) => event._tag)) // ["submit", "archive"]
}
```

Pass `events` whenever any event takes a payload, including private outcomes (`pay.done`, `pay.fail`, `deadline.after`). Inspect `uncovered` even on `checked` results. Missing event samples or exhausted budgets return `limited` (defaults: `depth` 32, `maxStates` 10,000, `maxSteps` 100,000).

Add `invariants` to check states and `transitions` to check every attempted step, including refusals. A `broken` result returns the failing rule name and a shortest replayable trace.

- `check.analyze` and `check.mermaid` inspect declared edges without running mappers or guards.
- `check.virtualClock()` advances actor deadlines deterministically without sleeping (`tests/quote.test.ts`).
- `check.interleave` tests valid merges of independent ordered event lanes (defaults: `maxSchedules` 10,000, `maxSteps` 100,000) and returns two replayable traces on `different` ([CORPUS.md#callback-order-needs-a-witness](CORPUS.md#callback-order-needs-a-witness)).

State deduplication ignores `Map`/`Set` insertion order by default. Pass `key(state)` for class instances or when collection order affects behavior. Only map two states to the same key if they have identical futures and invariant outcomes.

## Replay a schedule

Pure `verify`, `interleave`, and `replay` test the transition table and can apply both `fail` and `done` to the same visit. Use `simulate` and `explore` when timing and cancellation matter. In `examples/quote.ts`, each quote request can settle once. Late replies return `false`.

```ts
import { simulate, explore } from "@local/fsm/verify"
import { checkout } from "./quote.js"

const order = simulate(checkout)
const quote = order.job("quote")
order.advance(1999)
quote.reject("offline")
console.log(quote.resolve(0)) // false
console.log(order.pending.length, order.next) // 0 2000
order.advance(1)
console.log(order.get()) // { price: 12, _tag: "priced" }

const result = explore(checkout, {
  events: ["checkout"],
  tasks: { quote: [{ value: 0 }, { error: "offline" }] },
  invariants: {
    positive: ({ get }) => {
      const state = get()
      return state._tag === "waiting" || state.price > 0
    },
  },
})
if (result._tag === "broken") console.log(simulate(checkout, result.trace).steps)
```

Replay any captured command sequence with `simulate(model, trace)`. Each settlement records its activation ID, so a reply from an earlier visit cannot settle its replacement.

- `simulate` starts with one subscriber. `pause()` removes it, `resume()` restores it, and `start()` pins work until `stop()`.
- `explore` searches sampled public events handled by the current row, sampled answers for pending tasks, and jumps to `next` (add `advances` for smaller steps or `lifecycle` for pause/resume/start/stop). When one `advance` delivers multiple timers, `explore` checks invariants and branches between deliveries. Tied deadlines otherwise fire in registration order.
- A `broken` result reports `now` and `step`, and its `trace` can end with an `advance` carrying `through` to stop after that numbered step (call `advance(0)` after replaying to fire remaining timers due at that instant).
- `explore` keeps distinct histories even at equal states because remaining deadlines or spent tasks can differ. Defaults are `depth` 8 and `maxSchedules` 10,000 (`limited` if exceeded). `checked` covers only the supplied samples. Use actor tests for manual workers, watches, slots, and real promise timing.

### Explore a tree

Provide recursive `children` samples for declared child machines, as in `examples/socket.ts`. `simulate` exposes the same child names as the actor, each with its own `get`, `send`, `job`, `pending`, `steps`, `outputs`, and `children`, while the root owns time, the trace, and lifecycle.

```ts
import { explore, simulate } from "@local/fsm/verify"
import { socket } from "./socket.js"

const side = { events: [{ _tag: "finish", bytes: 3 }], tasks: {} } as const
const result = explore(socket, {
  events: [],
  tasks: {},
  children: { reader: side, writer: side },
  invariants: {
    // Deliberately too strict so the search returns a replayable example.
    bothOpen: ({ children }) => Boolean(children.reader) === Boolean(children.writer),
  },
})
if (result._tag === "broken") {
  const replay = simulate(socket, result.trace)
  console.log(replay.children.reader?.get(), replay.children.writer?.get())
}
```

Each child command records its ancestor names and activation IDs, so replaying a command from a cancelled visit fails even if the same child is active again. The shared clock counts deliveries across the whole tree, allowing traces to stop between tied sibling timers. See `tests/tree.test.ts` for a grandchild task failure.

## Restore a saved workflow

Use `snapshot` to save a single state. Include the tag and all stored fields in the schema. Pass the decoded state as `initial` when creating the next actor.

```ts
import * as f from "@local/fsm"
import * as persist from "@local/fsm/persist"
import { z } from "zod"

const door = f.machine("locked", { locked: { unlock: "open" }, open: { lock: "locked" } })
const store = persist.snapshot(z.object({ _tag: z.enum(["locked", "open"]) }))

const saved = await store.save(door.next.unlock().state)
if (saved._tag !== "ok") throw Error(saved._tag)

const restored = await store.restore(saved.value)
if (restored._tag !== "ok") throw Error(restored._tag)
const app = f.actor(door, { initial: restored.value })
console.log(app.get()) // { _tag: "open" }
```

`persist.snapshot` defaults to version `1` and a 1 MiB UTF-8 limit for the entire envelope. Use `migrate` to accept older versions. A migration must return input for the current schema.

| Operation                           | Failure results                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------ |
| `await persist.decode(schema, raw)` | `invalid` carries validation issues. `schemaError` carries an exception thrown by the validator. |
| `await store.save(state)`           | Both decode failures, `tooLarge` or `encodeError`.                                               |
| `await store.restore(text)`         | Both decode failures, `tooLarge`, `invalidJSON`, `invalidSnapshot` or `wrongVersion`.            |

All three return `{ _tag: "ok", value }` on success. Use `encode` to convert values that cannot round-trip through JSON, including dates, maps, sets, `undefined`, `-0`, non-finite numbers, sparse arrays and getters. See `tests/persist.test.ts`.

Starting a restored actor can repeat a write. Use idempotency keys for durable mutations. With `f.history`, validate the optional `_history` record and each remembered leaf under its group path.

### Save a tree and resume a partial join

Use `persist.tree(model, { state, children })` with a Standard Schema for each node's stored state (see `examples/socket-store.ts`). Construction validates schema names and Standard Schema interfaces for every descendant, including inactive rows. Version, byte limit, and migrations apply to the entire tree, and migrated data runs through the current tree schemas and membership checks.

```ts
import * as f from "@local/fsm"
import { socket } from "./socket.js"
import { store } from "./socket-store.js"

const app = f.actor(socket).start()
app.children.reader!.send({ _tag: "finish", bytes: 3 })
const saved = await store.save(app)
app.stop()
if (saved._tag !== "ok") throw Error(saved._tag)

const restored = await store.restore(saved.value)
if (restored._tag !== "ok") throw Error(restored._tag)
const next = f.actor(socket, { restore: restored.value }).start()
next.children.writer!.send({ _tag: "finish", bytes: 5 })
const state = next.get()
if (state._tag === "released") console.log(state.reader.bytes + state.writer.bytes) // 8
next.stop()
```

Save a running actor between commands. `tree.save` captures every declared child and completed member synchronously before awaiting validation, rejects missing or inactive children, and reports schema issues at the failing node path. Manual slots, callbacks, pending promises, elapsed time, and queued events stay outside the snapshot.

If a parent projector throws on child completion, `onError` receives the error, the child stays closed, and `save` returns `invalid` at the child path until the parent leaves that visit so a restore never treats a rejected reply as a successful join.

`restore` and `initial` are mutually exclusive. Supply services again. Relative timers restart with their full delay, absolute deadlines use the saved timestamp, and active tasks run again. Completed join members contribute their saved results without restarting or emitting outputs again. See `tests/tree-persist.test.ts`.

## Check the prototype

Run these commands from the repository root.

| Command              | What it checks                                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm run consumer`  | Builds and packs the library, typechecks the README’s TypeScript and TSX examples, and runs the compiled TypeScript examples under Node for TypeScript 5.9, 6.0 and 7.0. |
| `pnpm run check`     | Adds formatting, lint, project typechecking, tests, bundle checks, benchmarks and the offline demo.                                                                      |
| `pnpm run size`      | Measures [bundle costs](DESIGN.md#what-each-import-includes) and checks which modules each import includes. Framework peers stay external.                               |
| `pnpm run benchmark` | Builds and executes the toggle, actor, request, payment and auto-save consumers. Add `--baseline` for the [historical comparison](DESIGN.md#historical-measurements).    |
| `pnpm run corpus`    | Checks [725 replays and the offline inspector](CORPUS.md#reproduce-a-case). Requires the separate source corpus.                                                         |
