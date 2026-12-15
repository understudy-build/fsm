# @local/fsm

`@local/fsm` gives each state in a TypeScript workflow its own actions and cancels outdated work when you leave a visit.

## Install and run

Requires Node 24 and pnpm 12. Build and pack from `fsm-prototype/`:

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm pack --pack-destination artifacts
```

To use it from a sibling app, install the tarball:

```sh
pnpm add ../fsm-prototype/artifacts/local-fsm-0.1.0.tgz
```

Save as `gallery.mts` inside `fsm-prototype/` (or the installed app) and run `node gallery.mts`:

```ts
import * as f from "@local/fsm"

const photo = f.state<{ file: string }>()
const gallery = f.machine("grid", {
  grid: { open: "preview" },
  preview: photo({ open: "preview", close: "grid" }),
})

const viewer = f.actor(gallery)
viewer.send({ _tag: "open", file: "pier.jpg" })
const closePier = viewer.at("preview")?.close

viewer.send({ _tag: "open", file: "beach.jpg" })
console.log(closePier?.()) // { _tag: "stale" }
console.log(viewer.get()) // { _tag: "preview", file: "beach.jpg" }
```

A **machine** defines transitions and is shared across instances. An **actor** holds one live state. A **visit** spans one entry to exit; re-entering the same state tag starts a new visit, so actions captured via `at(tag)` return `{ _tag: "stale" }` once that visit ends. `at(tag)` returns `undefined` outside that state, whereas `send` targets whichever visit is active when the event runs.

Read `get()` for the current state and pass a listener to `subscribe(render)` for later commits (returns an unsubscribe function). Pure `send` calls work without `start()`.

[Data & refusals](#carry-data-and-refuse-an-action) · [Validation](#validate-state-fields) · [Requests & deadlines](#run-a-request) · [Auto-save](#auto-save-while-the-user-keeps-typing) · [UI adapters](#choose-who-owns-the-work) · [Nesting & history](#nest-states-under-a-group) · [Children & joins](#share-a-child-across-states) · [Concurrent work](#load-independent-data-together) · [Verification](#check-that-a-goal-stays-reachable) · [Simulation](#replay-a-schedule) · [Persistence](#restore-a-saved-workflow)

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

Use `next` to chain a known path, `step(state, event)` when every possible source state must handle the event at compile time, and `attempt` for dynamic dispatch. None of the three start timers or requests.

## Carry data and refuse an action

Declare trusted record fields with `f.state<Fields>()`. A bare destination such as `edit: "draft"` accepts the destination fields directly; use `f.to(destination, mapper)` to compute fields, refuse a transition, or emit outputs.

```ts
import * as f from "@local/fsm"

const article = f.state<{ title: string }>()
const review = f.machine(
  { _tag: "draft", title: "" },
  {
    draft: article({
      edit: "draft",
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
post.send({ _tag: "edit", title: "Field notes" })
post.send("submit") // Review requested for Field notes
```

`f.refuse(reason)` rejects the transition without committing. `f.emit(data, output)` attaches one output or an ordered array to an `accepted` step. Actors require `onOutput` whenever a machine can emit, and deliver outputs after notifying subscribers. Keep mappers synchronous and side-effect-free, because `can` runs them.

- A plain row like `closed: {}` drops event payloads. A row with only optional fields (`f.state<{ title?: string }>()({})`) accepts either no argument or a record.
- Trusted rows shallow-copy **all enumerable own fields** and set the destination `_tag` last. Because variables can carry extra keys beyond a fresh literal, use a projector (`f.state(({ title }: { title: string }) => ({ title }))`) to pick specific fields at runtime. `_tag` is reserved.
- Mappers in `f.to` and `f.stay` return the complete destination fields; omitted fields are dropped.
- TypeScript erases `f.state` types at runtime. Use [`f.schema`](#validate-state-fields) when transitions must validate values.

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

Use `f.state<Fields>()` for records, multiple fields, or explicit projections. Like `f.state`, `f.value` erases its TypeScript type at runtime; decode untrusted inputs before sending them.

## Validate state fields

Pass a synchronous [Standard Schema v1](https://standardschema.dev/schema) validator (such as Zod 4 or Valibot) to `f.schema`. It returns a row builder like `f.state` for plain objects without `_tag` whose top-level output keys are enumerable. Bundlers omit the validation adapter when you use only `f.state`.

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

Callers pass the schema input; state readers, guards, and tasks see the parsed output.

- Bare destinations strip `_tag` from event fields (or from the latest source state for a task or timer), run the schema, and re-attach the destination `_tag`. The schema decides whether extra keys are stripped, kept, or rejected.
- `f.to`, `f.stay`, and `f.emit` supply destination schema input and parse once per accepted transition; refusals and skipped branches bypass validation. Initial states and restored snapshots must already hold output fields; [decode untrusted snapshots](#restore-a-saved-workflow) first.
- Failed checks throw `f.ValidationError` (preserving validator `issues` and paths) without committing or notifying subscribers. Queued sends and worker replies route the error to `onError`. Use `f.refuse` for expected domain rejections.
- Keep schemas synchronous and pure, because `can`, replay, and verification run them. Returning a promise throws `TypeError` (and may already have started work). For async validation, call [`persist.decode`](#restore-a-saved-workflow) before dispatch and send the decoded value to a row that accepts it without re-transforming.

## Run a request

Declare async work on the owning row with `f.task`. Each entry to `loading` starts a fresh visit and aborts the previous request, so a late reply from Paris cannot overwrite Lyon (see [examples/city.ts](examples/city.ts)).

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

A single bare `done` targeting `f.state<Fields>()` expects the task service to resolve to those fields; a plain destination keeps the default result `void`. Pure replay still uses `{ _tag: "lookup.done", value: { place: "LYON" } }`, while live actors reject private task events from external callers.

To map a primitive result into named fields, type the task explicitly: `f.task<string>()({ done: f.to("ready", (_, place) => ({ place })), fail: "failed" })`. Projectors and schemas on bare task and timer destinations read the latest **source state**. Use explicit mappers to extract fields from failures, finite result cases, or ordered branch arrays.

### Match finite results and set a deadline

Use `match` instead of `done` for an exhaustive string or tagged result union, and `f.after(ms, next)` for a visit-scoped deadline (see [examples/payment.ts](examples/payment.ts)).

```ts
import * as f from "@local/fsm"
import * as v from "valibot"

const invoice = f.schema(v.object({ invoice: v.string() }))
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

Tasks and `f.after` timers are named row keys (`tasks.pay` binds `pay`; public events and tasks in different rows can share a name). They generate private events (`pay.done`, `pay.fail`, `deadline.after`) for pure replay.

- Tasks and timers start on entry. Leaving the visit cancels timers, aborts `signal`, and discards late replies (aborting a client request cannot undo a server commit).
- Omit `input` to pass the full entry state to the service. Thrown errors and rejected promises reach `fail` as `unknown`.
- `f.after` triggers a state transition, whereas `f.waitFor`'s `signal` only cancels the wait promise. `f.waitFor` never starts work, resolves immediately if the actor is already in the target state, rejects with `signal.reason` on abort, and rejects with `f.Stopped` on `stop()`.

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

`auto-save.ts` (local imports below use TypeScript `NodeNext` `.js` specifiers):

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

- `edit: "editing"` enters a new visit and resets `debounce`; `f.stay` updates the current visit without aborting `save`.
- Annotating the `f.stay` event parameter with `v.InferInput<typeof fields>` keeps `edit`'s input type aligned with `idle` and `editing`.
- Only `f.skip` falls through to the next branch in an array; the final branch must decide. Test `queued === undefined` rather than truthiness so clearing the editor (`""`) still saves.

`auto-save-http.ts` (throw on non-2xx because `fetch` resolves on HTTP errors):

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

Changing `model` or `options.key` replaces the actor and stops the previous one. A present action method only means the current state handles that event; a guard can still return `refused`.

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

Omit `.start()` to pause work whenever no readers are subscribed. Suppose `saving` is writing A with C queued when the last reader unmounts:

| Owner                                      | After the last reader leaves                                                       |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| `useMachine(drafts, …)`                    | Aborts A and discards C.                                                           |
| `useActor(session)` without `start()`      | Finishes A (`onUnsubscribe: "finish"`), then waits for a reader before starting C. |
| `useActor(session)` with `session.start()` | Finishes A and immediately starts C on success, even with no readers.              |

With React `useMachine`, work starts on the first committed subscription. Strict Mode replays that subscription without launching a second request or invalidating actions, and server or discarded renders start no work. Unmounting or changing `model` or `key` stops the owner and revokes its handles. Hiding an `<Activity>` stops work if no subscription returns before the next microtask; showing it again starts fresh work at the last parent state.

For a shared actor, the first subscriber starts work and removing the last subscriber cancels work by default without ending the current visit. `start()` pins work until `stop()`, which aborts even finishing tasks, clears listeners, and revokes captured methods while keeping the last state for a later restart. See [examples/auto-save-react.tsx](examples/auto-save-react.tsx) for remount text restoration.

### Narrow a live view

`view.is("uploading")` narrows the state, its fields, actions, and children together. `view.can("cancel")` narrows to every row with a public `cancel` action by checking method presence without running guards (so the call can still return `refused`). Direct `if (view.actions.cancel)` narrows only the method; use `view.actions.cancel?.()` when absence is expected.

`view.match` requires one handler for each remaining state (after `is` or `can` guards, only the matching states are required; negated guards exclude them). Pass `{ otherwise: (rest) => … }` for a partial match where `rest` is narrowed to the unhandled states and supports further `is`, `can`, or `match` calls. An `undefined` arm falls through to `otherwise`, whereas returning `undefined` from a handler completes the match. Children remain optional before mount, during SSR, and after completion. For plain tagged values outside a view, use `f.match(value, arms)`.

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

### React, Vue, Svelte, and Solid

Each adapter exports `useMachine` and `useActor`. Both expose live views of declared children at every depth, refreshing the view when a child commits even if the parent state stays unchanged. Named manual slots appear on their owning `useMachine` view. Pass a selector to `useActor` to subscribe to a derived value instead.

| Import from                  | Read the view                                  | Call an action                           |
| ---------------------------- | ---------------------------------------------- | ---------------------------------------- |
| `@local/fsm/react`           | `editor`                                       | `editor.actions.edit({ draft })`         |
| `@local/fsm/vue`             | `editor.value` in setup, `editor` in templates | `editor.value.actions.edit({ draft })`   |
| `@local/fsm/svelte`          | `editor.current`                               | `editor.current.actions.edit({ draft })` |
| `@local/fsm/solid` (Solid 2) | `editor()`                                     | `editor().actions.edit({ draft })`       |

- React: an inline `useActor` selector creates a new memo per render (so it can safely capture props); wrap expensive selectors in `useCallback`.
- Svelte: `useActor` selectors cache by state object reference.
- Vue: connects on `onMounted` inside components (staying cold during SSR), or immediately inside a standalone `effectScope()`.
- Solid: connects in `onSettled`.

## Nest states under a group

Use `f.nest(initial, states)(common)` to share events, tasks, timers, children, or joins across nested states, and `f.history(group)` to return to the last exited leaf (see [examples/player.ts](examples/player.ts)).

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

- Nested groups require inferred tables (`f.machine(initial, rows)`). A group can start in another group. Target names resolve from the declaring scope outward; use the full dotted path to target a leaf in another group. Dots separate path segments in nested tables (flat tables still allow literal dots).
- A leaf handles an event before its parent, and a refusal consumes the event. Inherited transitions resolve in the parent's scope. Activity names (tasks, timers, batches, resources, children, joins, `when` rules) cannot collide along a path; conflicting names throw at machine construction.
- Entering a leaf starts a new leaf visit even when its tag is unchanged. Parent work and children stay alive across sibling transitions and stop when exiting the group (tasks still restart when their input key changes).
- Use `player.groups.active.matches(state)` for plain state values or `view.is(player.groups.active)` for live views. Runtime tags, replay traces, `view.match` arms, graph edges, and snapshots all use full leaf paths. Mappers declared on a parent see the common fields across its leaves and a `string` tag.
- `f.history("active")` restores the last exited leaf and its stored fields (falling back to the initial leaf before the first exit, with the initial leaf's input type). History starts fresh work without resuming expired timers or exited children. When persisting a history-enabled machine, validate the optional `_history` record in the snapshot schema (see [tests/hierarchy.test.ts](tests/hierarchy.test.ts)).

## Share a child across states

Declare a child with `f.child` where its lifetime belongs. In [examples/editor.ts](examples/editor.ts), `writing` and `preview` share one `draft` child through a flat `f.group`, and the parent actor binds the save service once.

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

Children inherit the parent's clock. Switching between `writing` and `preview` keeps the draft's debounce timer and pending save alive; leaving the group aborts both, and reopening starts a fresh child. Always read `screen.children.draft` for the current instance. Borrowed child handles support `get`, `subscribe`, `can`, `at`, and `send`; only the parent controls startup and shutdown.

`f.group(rows, common)` spreads shared events, children, and joins into each flat row without renaming tags. A local handler always wins, even when it returns `refused`. Spread a group's `states` into another group to nest fallbacks, and use `open.matches(state)` to narrow to group members. Flat groups do not accept tasks or timers in `common` (use `f.nest` for nested group work, or `watch: f.across([{ from: open.tags, run: (_, { after }) => after(60_000, "close") }])` for a flat-group deadline).

## Return a child result to its parent

Pass `{ done }` to `f.child` to map child completion states to parent destinations (see [examples/checkout.ts](examples/checkout.ts)).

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
order.children.approval!.at("asking")!.approve({ amount: 42 })
console.log(order.get()) // { amount: 42, _tag: "paid" }
order.stop()
```

A parent destination that keeps child fields must use a projector (`f.state(project)`) or `f.schema`; a plain destination discards them, and TypeScript checks that the child state supplies the required fields. When the child reaches a `done` state, it delivers its final outputs, stops before starting work in that state, and queues a private reply (`approval.done.approved`). Leaving `review` invalidates old child actions and discards queued replies.

- A single row starts a new child on every entry, including self-entry. A child that completes while remaining inside its group stays absent until the next group visit.
- When the last subscriber leaves an unpinned parent, the actor cancels work and revokes child handles while remembering child states and finished results (including partial joins); resubscribing creates fresh handles at those states. Explicit `stop()` clears child positions so the next `start()` restarts children from scratch at the parent's current state.
- Nest `children` service bindings to match the declaration tree (`children: { document: { children: { draft: { tasks } } } }`). Actor construction validates child names and task bindings throughout the tree, even for inactive rows.

## Wait for several children

Use `f.join` to run a fixed set of children concurrently and transition once every member reaches its selected state (see [examples/socket.ts](examples/socket.ts)).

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

Use the same [editor](examples/editor.ts) and `children` bindings across React, Vue, Solid, and Svelte. Each declared child publishes `{ state, actions }` (and its own `children`) under its row name. React reads task and output callbacks from the latest committed render without restarting in-flight work.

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

`children.draft` is `undefined` before mount (including SSR) and after the child stops. Re-entering `open` starts a fresh child and invalidates actions captured from the old one. See [examples/editor-react.tsx](examples/editor-react.tsx) for preserving textarea text across preview toggles.

## Load independent data together

A row can declare multiple named tasks and timers that run concurrently (see [examples/account.ts](examples/account.ts)). This snippet uses `simulate` from `@local/fsm/verify` to control replies and time deterministically (see [Replay a schedule](#replay-a-schedule)). To run it outside `fsm-prototype/`, copy [examples/account.ts](examples/account.ts) beside your file and change `"../src/index.js"` to `"@local/fsm"`.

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

- A task with `input: "team"` uses that selected field as its restart key. A `stay` that changes `team` aborts the old request and starts a new one while leaving `profile` and the deadline untouched. Completed jobs remain spent until their key changes, the owner exits, or the actor stops.
- Keys compare with `Object.is`, and missing optional fields select `undefined`. Omitting `input` passes the full entry state with one activation per visit. Pass an explicit `key` to override the default (for example, `key: () => 0` keeps a selected write in flight across edits). For a relative timer that restarts on a `stay` when a key changes, use `f.after(ms, { key, next })`. Task and timer names must each be unique across the machine.
- Object inputs compare by reference **after parsing**. A `stay` that passes the same plain record or array through a cloning schema preserves its reference when parsed data is unchanged; a new object still restarts the task. To key by one nested field while passing the whole object, use `input: "query", key: ({ query }) => query.city`.

### Use absolute deadlines and debounce

`f.after` measures a duration from entry, `f.deadline` schedules at an absolute millisecond timestamp read from state (finite, nonnegative; fractional ms allowed), and `f.debounce` resets its delay on every accepted public input. Actors default to `Date.now()`; pass a `clock` with a numeric `now` getter and `schedule` to override time. The simulator starts at `0`.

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

The actor validates the next state's work keys before committing; an invalid deadline (`RangeError`) or duplicate batch ID (`TypeError`) rejects the transition and leaves current work intact.

A deadline fires once per timestamp; changing it on a `stay` replaces the timer, and an overdue timestamp fires on the next clock turn (including `advance(0)`). A debounce resets on every accepted public input even when fields repeat, while private replies keep its due time. Resuming after a pause starts a fresh debounce delay and recalculates remaining time until an absolute deadline.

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

Bind `tasks.check` as `(id, { id, signal }) => Promise<number>`. IDs must be distinct strings or safe integers. The first rejection aborts sibling items and sends `{ id, cause }` (`f.BatchFailure<K>`) to `fail`. Successful replies produce a serializable `readonly f.Item<K, V>[]` (`{ id, value }`) in selection order; an empty list resolves immediately with `[]`. Pass a state field name (`f.batch<number>()("ids", ...)`) to read IDs from state; a changed list or order replaces the batch, while equal IDs in the same order keep pending items.

For computed IDs with result mappers, pass a callback receiving `{ to, stay }` as the second argument so TypeScript infers the ID type before checking mappers (an unannotated selector paired with an object of `f.to` calls can infer `unknown`):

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

`f.when` evaluates rules in declaration order until one accepts, repeating in each destination before publishing one commit or starting work. Rule names are local to each state. Refusals inside `f.when` let the next rule try and do not widen `f.ReasonOf`. Outputs preserve transition order; initial rules settle before the first read and deliver outputs on first activation. A cycle or more than 1,000 automatic transitions throws `RangeError` before commit. Verification covers automatic edges under the triggering event (or an empty trace at startup).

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

Bind acquisition as `tasks.reserve` and compensation as `tasks["reserve.release"]`. Store the receipt in its owning visit via `f.stay`; exiting the visit, changing the key, pausing, or stopping aborts acquisition and releases any receipt. A receipt that arrives after exit goes straight to release with an independent `AbortSignal`.

Pausing or stopping preserves the last domain state, so a stored receipt can outlive the released resource (including in saved snapshots); resuming starts a fresh acquisition. Release failures route to `onError` as `f.ReleaseFailed` (`resource`, `receipt`, `cause`, and a single-use `retry()`). Because `retry()` lives only in memory, persist domain state separately if recovery must survive a reload.

## Install a manual child slot

Use `f.slot` when a child needs a dynamic initializer (`initial`), a per-key lifetime, or completion mapped to a parent **event** (for example, `done: { approved: ({ amount }) => ({ _tag: "apply", amount }) }`) instead of a row destination.

Bind services on the slot: `const save = f.slot(drafts, { as: "draft", tasks: draftWork(id) })`. Look up a live child with `save.get(parent)` or `game.get(parent, id)` and pass it to `useActor`. Slots return `f.ChildOf<typeof drafts>` and expose nested declared children through `.children`. See [tests/child.test.ts](tests/child.test.ts).

| Installation                                                          | Child lifetime                         | View access               |
| --------------------------------------------------------------------- | -------------------------------------- | ------------------------- |
| `work: f.on({ writing: save })`                                       | One visit to `writing`                 | `children.draft`          |
| `watch: f.across([{ from: open.tags, run: save }])`                   | Across `writing` and `preview`         | `children.draft`          |
| `each: f.keyed({ keys: s => s.games, run: game })` with `as: "games"` | One child per continuously present key | `children.games?.get(id)` |

Give concurrent views distinct `as` names; omit `as` for background slots that only report a result. In React `useMachine`, keep child names and worker registrations fixed for a given `key` (callbacks can change on each render).

## Manage streams and subscriptions

Use `f.task` for one-shot promises. For progress events, streams, or subscriptions, bind a manual worker with `work: f.on({ loading: run })`. It receives `(entryState, { signal, get, send, after })` and can return a cleanup function, a reply event, or a promise resolving to either. Call `get()` to read fields updated by `f.stay`. Pass `{ key: (state) => ..., run }` inside `f.on` or `f.across` to restart the worker when its key changes.

| Lifetime                            | Example                                                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| One request reporting progress      | [examples/search.ts](examples/search.ts) marks worker replies `internal` so external callers cannot send them.                       |
| Connection shared across states     | [tests/actor.test.ts](tests/actor.test.ts) uses `watch: f.across([...])` with a state list in `from` and optional `key` replacement. |
| Subscription per visible item       | [examples/scoreboards.ts](examples/scoreboards.ts) uses `each: f.keyed(...)`; removing and re-adding an ID revokes the old feed.     |
| Queued edits behind an active write | [examples/documents.ts](examples/documents.ts) separates debounce and write lifetimes.                                               |

## Use existing state and event types

Use `f.machine<Contract>()({ initial, states, internal })` when your application already owns tagged unions (or builds them with `f.Cases`), as in [examples/search.ts](examples/search.ts). The contract defines `state`, `event`, and optional `output` and `reason`; for schema-backed rows, the event contract supplies input and the state contract describes output.

The object form `f.machine({ initial, states, internal })` also works for inferred machines that need `internal` worker events. Events listed in `internal` stay hidden from `actor.send` and `actor.at` while remaining valid in `step`, `attempt`, and replay. Tasks, timers, children, and joins reserve their own reply tags automatically. Use `f.match(state, arms)` for exhaustive branching on any tagged state, event, or output.

## Derive types from a machine

All type helpers erase completely at runtime:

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

- `ignored` means the active state has no handler for the event; `refused` means a handler rejected it; `stale` means the captured method's visit ended.
- Calling `send` inside a callback returns `queued`. Ownership (`generation` or worker `signal`) is re-checked at delivery; if an earlier event ended the visit, the queued message is dropped. Use `onStep` to trace deliveries. Exceeding `maxSteps` (default `10_000` synchronous attempts per `send`) throws `f.FeedbackLoop`.
- Synchronous mapper exceptions and `f.ValidationError` propagate to a direct caller without committing. Queued, worker, and observer exceptions go to `onError`, or rethrow in a microtask if `onError` is omitted. Task rejections follow the task's `fail` branch.

## Check that a goal stays reachable

`@local/fsm/verify` explores transitions breadth-first to check invariants and verify that every reachable state still has a path to a goal.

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
- `check.virtualClock()` advances actor deadlines deterministically without sleeping ([tests/quote.test.ts](tests/quote.test.ts)).
- `check.interleave` tests valid merges of independent ordered event lanes (defaults: `maxSchedules` 10,000, `maxSteps` 100,000) and returns two replayable traces on `different` ([CORPUS.md#callback-order-needs-a-witness](CORPUS.md#callback-order-needs-a-witness)).

State deduplication ignores `Map`/`Set` insertion order by default. Pass `key(state)` for class instances or when collection order affects behavior; only map two states to the same key if they have identical futures and invariant outcomes.

## Replay a schedule

Pure `verify`, `interleave`, and `replay` test the transition table and can apply both `fail` and `done` to the same visit. Use `simulate` and `explore` to run an actor session with controlled tasks and virtual time: each job handle settles its exact activation at most once, and late calls return `false` (copy [examples/quote.ts](examples/quote.ts) beside your code if running outside `fsm-prototype/`).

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

- `simulate` starts with one subscriber: `pause()` removes it, `resume()` restores it, and `start()` pins work until `stop()`.
- `explore` searches sampled public events handled by the current row, sampled answers for pending tasks, and jumps to `next` (add `advances` for smaller steps or `lifecycle` for pause/resume/start/stop). When one `advance` delivers multiple timers, `explore` checks invariants and branches between deliveries; tied deadlines otherwise fire in registration order.
- A `broken` result reports `now` and `step`, and its `trace` can end with an `advance` carrying `through` to stop after that numbered step (call `advance(0)` after replaying to fire remaining timers due at that instant).
- `explore` keeps distinct histories even at equal states because remaining deadlines or spent tasks can differ. Defaults are `depth` 8 and `maxSchedules` 10,000 (`limited` if exceeded). `checked` covers only the supplied samples; use actor tests for manual workers, watches, slots, and real promise timing.

### Explore a tree

Provide recursive `children` samples for declared child machines. `simulate` exposes the same child names as the actor, each with its own `get`, `send`, `job`, `pending`, `steps`, `outputs`, and `children`, while the root owns time, the trace, and lifecycle.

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

Each child command records its ancestor names and activation IDs, so replaying a command from a cancelled visit fails even if the same child is active again. The shared clock counts deliveries across the whole tree, allowing traces to stop between tied sibling timers. See [tests/tree.test.ts](tests/tree.test.ts) for a grandchild task failure.

## Restore a saved workflow

`@local/fsm/persist` validates untrusted inputs and versioned JSON snapshots using any Standard Schema library (such as Zod or Valibot).

- `await persist.decode(schema, raw)` returns `ok`, `invalid` (with `issues`), or `schemaError` (if the validator throws).
- `persist.snapshot(schema, options?)` creates a codec (`version` defaults to `1`, `maxBytes` defaults to `1_048_576` / 1 MiB). `save(state)` returns `ok`, `invalid`, `schemaError`, `tooLarge`, or `encodeError`; `restore(text)` returns `ok`, `invalid`, `schemaError`, `tooLarge`, `invalidJSON`, `invalidSnapshot`, or `wrongVersion`.
- `save` rejects non-JSON values (`Date`, `Map`, `Set`, `undefined`, `-0`, `NaN`, `Infinity`, sparse arrays, getters) with `encodeError` unless you supply `encode`.
- Pass a restored `value` as `f.actor(model, { initial })`. Starting a restored actor can re-run the entry state's task, so use idempotent writes for durable mutations. For machines using `f.history`, include the optional `_history` record in the state schema and validate each remembered leaf under its group path. See [tests/persist.test.ts](tests/persist.test.ts) for migrations and custom encoders.

### Save a tree and resume a partial join

Use `persist.tree(model, { state, children })` with a Standard Schema for each node's stored state (see [examples/socket-store.ts](examples/socket-store.ts)). Construction validates schema names and Standard Schema interfaces for every descendant, including inactive rows. Version, byte limit, and migrations apply to the entire tree, and migrated data runs through the current tree schemas and membership checks.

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

Passing `{ restore: restored.value }` to `f.actor` (mutually exclusive with `initial`) starts fresh visits with the saved data. Supply services again: timers restart with their full delay and active tasks re-run (use idempotency keys for durable writes), while already-completed join members contribute their saved result without restarting work or re-emitting outputs. See [tests/tree-persist.test.ts](tests/tree-persist.test.ts).

## Check the prototype

- `pnpm run check`: format, lint, typecheck, test, build, compile and run all README snippets against the packed tarball on TypeScript 5.9, 6.0, and 7.0, plus size, benchmark, authoring, and demo checks.
- `pnpm run size`: [bundle and tree-shaking measurements](DESIGN.md#what-each-import-includes) with framework peers external.
- `pnpm run benchmark --baseline` and `node scripts/authoring.mjs --baseline`: build and execute five minified consumers (`benchmarks/request.ts`, toggles, payment, autosave) across `14b14d6`, `c746100`, `e298929`, `ceb6286`, and the current checkout. See [bundle costs](DESIGN.md#what-each-import-includes).
- [CORPUS.md](CORPUS.md#reproduce-a-case): offline inspector and 725 corpus replays.
