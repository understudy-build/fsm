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

const photo = f.state(({ file }: { file: string }) => ({ file }))
const gallery = f.machine("grid", {
  grid: { open: "preview" },
  preview: photo({ open: "preview", close: "grid" }),
})

const viewer = f.actor(gallery)
viewer.send({ _tag: "open", file: "pier.jpg" })
const closePier = viewer.at("preview")?.close

viewer.send({ _tag: "open", file: "beach.jpg" })
console.log(closePier?.()) // { _tag: "stale" }
console.log(viewer.get()) // { file: "beach.jpg", _tag: "preview" }
```

A **machine** defines transitions and is shared across instances. An **actor** holds one live state. A **visit** spans one entry to exit; re-entering the same state tag starts a new visit, so actions captured via `at(tag)` return `{ _tag: "stale" }` once that visit ends. `at(tag)` returns `undefined` outside that state, whereas `send` targets whichever visit is active when the event runs.

Read `get()` for the current state and pass a listener to `subscribe(render)` for later commits (returns an unsubscribe function). Pure `send` calls work without `start()`.

[Validation](#validate-state-fields) · [Requests](#run-a-request-with-a-deadline) · [Concurrent tasks](#load-independent-data-together) · [Auto-save](#auto-save-while-the-user-keeps-typing) · [UI adapters](#choose-who-owns-the-work) · [Children](#share-a-child-across-states) · [Verification](#check-that-a-goal-stays-reachable) · [Simulation](#replay-a-schedule) · [Persistence](#restore-a-saved-workflow)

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

For trusted data, `f.state<Fields>()(handlers)` types a row and `f.to(destination, mapper)` supplies its required fields. Pass a projector to `f.state` when you want bare destinations (`edit: "draft"`) to select fields automatically.

```ts
import * as f from "@local/fsm"

const article = f.state(({ title }: { title: string }) => ({ title }))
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

`f.refuse(reason)` rejects the transition without committing. `f.emit(data, output)` attaches one output or an ordered array to an `accepted` step. Actors require `onOutput` whenever a machine can emit, and deliver outputs after notifying subscribers.

Keep mappers synchronous and side-effect-free, because `can` runs them.

- Bare destinations pass the event to the projector on public transitions, and the visit's latest state on task or timer completions. A type-only row (`f.state<{ title?: string }>()`) has no projector; a bare transition to it takes no payload and produces only `_tag`.
- Mappers in `f.to` and `f.stay` return the complete destination fields; omitted fields are dropped.
- TypeScript erases `f.state` types at runtime. Use [`f.schema`](#validate-state-fields) when transitions must validate values.

## Validate state fields

Pass a synchronous [Standard Schema v1](https://standardschema.dev/schema) validator (such as Zod 4 or Valibot) to `f.schema`. It returns a row builder like `f.state`, taking plain objects without `_tag` whose top-level output keys are enumerable. Bundlers omit the validation adapter whenever you use only `f.state`.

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

- Bare destinations pass event fields (or the latest source fields for a task or timer) with `_tag` stripped, then re-attach the destination `_tag` after parsing. The schema controls whether extra keys are stripped, kept, or rejected.
- `f.to`, `f.stay`, and `f.emit` supply destination schema input and run the parser once per accepted transition. Refusals and skipped branches bypass validation. Initial states and restored snapshots must already hold output fields; [decode untrusted snapshots](#restore-a-saved-workflow) first.
- Failed checks throw `f.ValidationError` (preserving validator `issues` and paths) without committing or notifying subscribers. Queued sends and worker replies route the error to `onError`. Use `f.refuse` for expected domain rejections.
- Keep schemas synchronous and pure, because `can`, replay, and verification run them. Returning a promise throws `TypeError` (and may already have started work). For async validation, call [`persist.decode`](#restore-a-saved-workflow) before dispatch and send the decoded value to a row that accepts it without re-transforming.

## Run a request with a deadline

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

Tasks and `f.after` deadlines are named row keys (`tasks.pay` binds the `pay` task; public events and tasks in different rows can share a name). They generate private events (`pay.done`, `pay.fail`, `deadline.after`) that pure transitions can replay and that the actor rejects from external callers.

Tasks and deadlines start on entry. Leaving the state cancels the deadline, aborts `signal`, and discards late replies (aborting a client request cannot undo a server commit). Omit `input` to receive the full entry state. Use `done` for a single success branch or `match` for an exhaustive tagged/string union; thrown errors and rejected promises reach `fail` as `unknown`. See [examples/payment.ts](examples/payment.ts) for confirmation, redirect, and failure handling.

`f.after` triggers a state transition, whereas `f.waitFor`'s `signal` only cancels the wait promise. `f.waitFor` never starts work, resolves immediately if the actor is already in the target state, rejects with `signal.reason` on abort, and rejects with `f.Stopped` on `stop()`.

## Load independent data together

A row can declare multiple named tasks and timers that run concurrently (see [examples/account.ts](examples/account.ts)). This snippet and [Replay a schedule](#replay-a-schedule) import models from `examples/`; in a separate app, copy [examples/account.ts](examples/account.ts) and [examples/quote.ts](examples/quote.ts) beside your code and change `"../src/index.js"` to `"@local/fsm"`.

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

Each task name and each timer name must be unique across the machine. Pass a `key` selector (or `f.after(ms, { key, next })`) to restart just that job when its key changes under `Object.is`; selecting `input` alone does not restart a job, and the selector must accept the fields of every row where it is installed. A completed job stays spent until its key changes, the state re-enters, or the actor stops. Each task chooses `onUnsubscribe: "finish"` independently of its siblings.

## Auto-save while the user keeps typing

Re-entering `editing` resets the debounce timer, while staying in `saving` keeps an in-flight write alive and retains only the latest unsaved text.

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

- `edit: "editing"` enters a new visit and resets `debounce`. `f.stay` updates the current visit without aborting `save`.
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

The first subscriber starts work; removing the last subscriber cancels work by default without ending the current visit (so React Strict Mode remounts do not invalidate captured actions). `start()` pins work until `stop()`, which aborts even finishing tasks, clears listeners, and revokes captured methods while keeping the last state for a later restart. See [examples/auto-save-react.tsx](examples/auto-save-react.tsx) for remount text restoration.

### React, Vue, Svelte and Solid

Each adapter is an optional peer entry exporting `useMachine` and `useActor`. Both return a view with `{ state, actions }` (plus `children` when `useMachine` installs [named children](#read-a-child-from-usemachine)). Pass a selector to `useActor` to subscribe to a derived value instead.

| Import from                  | Read the view                                  | Call an action                           |
| ---------------------------- | ---------------------------------------------- | ---------------------------------------- |
| `@local/fsm/react`           | `editor`                                       | `editor.actions.edit({ draft })`         |
| `@local/fsm/vue`             | `editor.value` in setup, `editor` in templates | `editor.value.actions.edit({ draft })`   |
| `@local/fsm/svelte`          | `editor.current`                               | `editor.current.actions.edit({ draft })` |
| `@local/fsm/solid` (Solid 2) | `editor()`                                     | `editor().actions.edit({ draft })`       |

Adapter specifics:

- React: an inline `useActor` selector creates a new memo per render (so it can safely capture props); wrap expensive selectors in `useCallback`.
- Svelte: `useActor` selectors cache by state object reference.
- Vue: connects on `onMounted` inside components (staying cold during SSR), or immediately inside a standalone `effectScope()`.
- Solid: connects in `onSettled`.

## Share a child across states

Declare a child where its lifetime belongs. In the [editor](examples/editor.ts), both `writing` and `preview` own the same draft. The actor supplies the save service once.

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

The draft inherits the parent clock. Switching tabs preserves its debounce deadline and pending save. Leaving the group aborts both. Reopening starts a fresh draft. Read `screen.children.draft` each time you need the current child. A borrowed handle can read, subscribe and send events. Only its parent controls when it starts and stops.

`f.group` copies shared entries into each member row. A local handler always wins, even when it returns `refused`. Spread a group's `states` into another group to nest fallbacks. Target leaf states directly and use `open.matches(state)` to narrow a state to group members. Shared entries can include children and events. For a deadline spanning the group, use `watch: f.across([{ from: open.tags, run: (_, { after }) => after(60_000, "close") }])`.

## Return a child result to its parent

In [checkout](examples/checkout.ts), each visit to `review` starts a new approval. The keys in `done` name child states. Each value names a parent destination.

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

The `paid` projector selects `amount` from the child's stored fields. TypeScript checks that the child can supply the projector or schema input. A plain destination discards the fields. The only parent action in `review` is `cancel`. The child delivers its final outputs, stops before starting work in the completed state, then queues a private reply. Cancel and retry invalidate both old approval actions and queued replies.

A child that completes inside its group stays absent until the next group visit. A single row owns a new child on every entry, including a transition back to itself.

When the last subscriber leaves an unpinned parent, the actor revokes child handles and cancels work. Resubscribing starts fresh handles at the latest child states and keeps finished results, including partial joins. This also applies during React’s Strict Mode subscription check. Calling `stop()` explicitly clears child positions. The next `start()` keeps the parent state and starts its children from scratch.

Bind each child's tasks and output handlers under its row name. Nest `children` at each level, just as you would read `app.children.document?.children.draft`. Actor construction checks child names and task bindings throughout the tree, even when a child starts later.

## Wait for several children

Use `f.join` for a fixed set of children. Each pair names a model and the state that finishes that member. In [the socket example](examples/socket.ts), either side can finish first.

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

The last completion queues one private `io.done` reply. A task and a join need distinct names because both reserve a `.done` reply. A destination projector or schema receives the tagged final states under `reader` and `writer`. Bind services under those same names. Leaving the owning row or group cancels unfinished members and drops partial results. A state other than the one selected for a member keeps it active.

## Read a child from `useMachine`

Use the same [editor](examples/editor.ts) and `children` bindings in React, Vue, Solid and Svelte. Each declared child publishes its current `{ state, actions }` under its row name. React reads task and output callbacks from the latest committed render without restarting a pending save.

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

`children.draft` is `undefined` before mount (including SSR) and after the child stops. Re-entering `open` starts a fresh child, and actions captured from the old one return `stale`. Child commits refresh the parent view without sending parent events. See [examples/editor-react.tsx](examples/editor-react.tsx) for preserving textarea text across preview toggles.

## Install a manual child slot

Use `f.slot` when a worker needs an initializer, a per-key lifetime or a result mapped to a parent **event**. For example, `done: { approved: ({ amount }) => ({ _tag: "apply", amount }) }` sends `apply` to the parent. A row's `f.child` maps to a **destination**. To migrate a manual worker, change its constructor from `f.child` to `f.slot`.

Bind services on the slot, as in `const save = f.slot(drafts, { as: "draft", tasks: draftWork(id) })`. The `initial` option can read the entry state or key. Look up a live child with `save.get(parent)` or `game.get(parent, id)` and pass it to `useActor`. A slot returns the same borrowed handle type as a declared child, `f.ChildOf<typeof drafts>` for this draft. A slotted editor exposes its draft through `editorSlot.get(parent)?.children.draft`. See [manual slot tests](tests/child.test.ts).

| Installation                                                          | Child lifetime                         | View access               |
| --------------------------------------------------------------------- | -------------------------------------- | ------------------------- |
| `work: f.on({ writing: save })`                                       | One visit to `writing`                 | `children.draft`          |
| `watch: f.across([{ from: open.tags, run: save }])`                   | Across `writing` and `preview`         | `children.draft`          |
| `each: f.keyed({ keys: s => s.games, run: game })` with `as: "games"` | One child per continuously present key | `children.games?.get(id)` |

Give concurrent views distinct names. Omit `as` for background slots that only report a result. In React, keep child names and worker registrations fixed for a given `key`. Callbacks can change on each render.

## Manage streams and subscriptions

Use `f.task` for a one-shot promise. For progress events, streams, or subscriptions, bind a worker with `work: f.on({ loading: run })`. It receives `(entryState, { signal, get, send, after })` and can return a cleanup function, a reply event, or a promise resolving to either. Call `get()` to read fields updated by `f.stay`. Pass `{ key: (state) => ..., run }` inside `f.on` or `f.across` to restart the worker when its key changes.

| Lifetime                            | Example                                                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| One request reporting progress      | [examples/search.ts](examples/search.ts) marks worker replies `internal` so external callers cannot send them.                       |
| Connection shared across states     | [tests/actor.test.ts](tests/actor.test.ts) uses `watch: f.across([...])` with a state list in `from` and optional `key` replacement. |
| Subscription per visible item       | [examples/scoreboards.ts](examples/scoreboards.ts) uses `each: f.keyed(...)`; removing and re-adding an ID revokes the old feed.     |
| Queued edits behind an active write | [examples/documents.ts](examples/documents.ts) separates debounce and write lifetimes.                                               |

## Use existing state and event types

Use `f.machine<Contract>()({ initial, states, internal })` when you already have tagged unions (or build them with `f.Cases`), as in [examples/search.ts](examples/search.ts). The contract defines `state`, `event`, and optional `output` and `reason`. For schema-backed rows, the event contract supplies the input and the state contract describes the output.

The object form `f.machine({ initial, states, internal })` also supports inferred machines that need `internal` worker events. Events listed in `internal` remain hidden from `actor.send` and `actor.at`, while staying valid in `step`, `attempt`, and replay. Tasks and timers reserve their own reply tags automatically.

For inferred machines, `f.StateOf<typeof model>`, `f.EventOf<typeof model>`, `f.ReasonOf<typeof model>`, and `f.OutputOf<typeof model>` extract those unions (`f.EventOf<typeof actor>` excludes internal events). Use `f.match(state, arms)` for exhaustive branching on any tagged state, event, or output.

## Diagnose a missing update

- `ignored` means the active state has no handler for the event; `refused` means a handler rejected it; `stale` means the captured method's visit ended.
- Calling `send` inside a callback returns `queued`. Ownership (`generation` or worker `signal`) is re-checked at delivery; if an earlier event ended the visit, the queued message is dropped. Use `onStep` to trace deliveries. Exceeding `maxSteps` (default `10_000` synchronous attempts per `send`) throws `f.FeedbackLoop`.
- Synchronous mapper exceptions and `f.ValidationError` propagate to a direct caller without committing. Queued, worker, and observer exceptions go to `onError`, or rethrow in a microtask if `onError` is omitted. Task rejections follow the task's `fail` branch.

## Check that a goal stays reachable

`@local/fsm/verify` explores transitions breadth-first to verify invariants and confirm every reachable state still has a path to a goal.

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

Pass `events` whenever any event takes a payload, including private outcomes (`pay.done`, `pay.fail`, `deadline.after`). Check `uncovered` even on `checked` results. Missing event samples or exhausted budgets return `limited` (defaults: `depth` 32, `maxStates` 10,000, `maxSteps` 100,000).

Add `invariants` to check states and `transitions` to check every attempted step, including refusals. A `broken` result returns the failing rule name and a shortest replayable trace.

- `check.analyze` and `check.mermaid` inspect declared edges without running mappers or guards.
- `check.virtualClock()` advances actor deadlines deterministically without sleeping ([tests/quote.test.ts](tests/quote.test.ts)).
- `check.interleave` tests valid merges of independent ordered event lanes (defaults: `maxSchedules` 10,000, `maxSteps` 100,000) and returns two replayable traces on `different` ([CORPUS.md#callback-order-needs-a-witness](CORPUS.md#callback-order-needs-a-witness)).

State deduplication ignores `Map`/`Set` insertion order by default. Pass `key(state)` for class instances or when collection order affects behavior; only map two states to the same key if they have identical futures and invariant outcomes.

## Replay a schedule

Pure `verify`, `interleave`, and `replay` test the transition table and can apply both `fail` and `done` to the same visit. Use `simulate` and `explore` to run an actor session with controlled tasks and virtual time: each job handle settles its exact activation at most once, and late calls return `false`.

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

Replay any captured command sequence with `simulate(model, trace)`. Each settlement records the activation ID, so a reply from an earlier visit cannot settle its replacement.

- `simulate` starts with one subscriber: `pause()` removes it, `resume()` restores it, and `start()` pins work until `stop()`.
- `explore` searches sampled public events handled by the current row, sampled answers for pending tasks, and jumps to `next` (add `advances` for smaller steps or `lifecycle` for pause/resume/start/stop). When one `advance` delivers multiple timers, `explore` checks invariants and branches between deliveries; tied deadlines otherwise fire in registration order.
- A `broken` result reports `now` and `step`, and its `trace` can end with an `advance` carrying `through` to stop after that numbered step (call `advance(0)` after replaying to fire remaining timers due at that instant).
- `explore` keeps distinct histories even at equal states because remaining deadlines or spent tasks can differ. Defaults are `depth` 8 and `maxSchedules` 10,000 (`limited` if exceeded). `checked` covers only the supplied samples; use actor tests for manual workers, watches, slots, and real promise timing.

### Explore a tree

Give each declared child its own samples, recursively. `simulate` exposes the same child names as the actor. Each active child has its own `get`, `send`, `job`, `pending`, `steps`, `outputs` and `children`. The root owns time, the trace and the lifecycle.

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

A child command records each ancestor's name and activation ID. Replaying a command from a cancelled visit fails even if the same child is active again. The clock counts deliveries across the tree, so a trace can stop between tied sibling timers. See [recursive schedules](tests/tree.test.ts) for a grandchild task failure.

## Restore a saved workflow

`@local/fsm/persist` validates untrusted inputs and versioned JSON snapshots using any Standard Schema library (such as Zod or Valibot).

- `await persist.decode(schema, raw)` returns `ok`, `invalid` (with `issues`), or `schemaError` (if the validator throws).
- `persist.snapshot(schema, options?)` creates a codec (`version` defaults to `1`, `maxBytes` defaults to `1_048_576` / 1 MiB). `save(state)` returns `ok`, `invalid`, `schemaError`, `tooLarge`, or `encodeError`; `restore(text)` returns `ok`, `invalid`, `schemaError`, `tooLarge`, `invalidJSON`, `invalidSnapshot`, or `wrongVersion`.
- `save` rejects non-JSON values (`Date`, `Map`, `Set`, `undefined`, `-0`, `NaN`, `Infinity`, sparse arrays, getters) with `encodeError` unless you supply `encode`.
- Pass a restored `value` as `f.actor(model, { initial })`. Starting a restored actor can re-run the entry state's task, so use idempotent writes for durable mutations. See [tests/persist.test.ts](tests/persist.test.ts) for migrations and custom encoders.

### Save a tree and resume a partial join

Use `persist.tree(model, { state, children })` with a Standard Schema for each node's stored state. The [socket codec](examples/socket-store.ts) supplies a schema for the parent and both sides. The codec checks the schema names and Standard Schema interfaces for every descendant at construction, including inactive rows. The version, byte limit and migrations apply to the entire tree. Migrated data passes through the current tree schemas and membership checks.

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

Save a running actor between commands. The codec captures every declared child and completed member before awaiting validation. It rejects missing and inactive children and reports schema issues at the failing node. Use JSON-safe stored fields. Manual slots, callbacks, pending promises, elapsed time and queued events stay outside the snapshot.

If a parent projector throws on completion, `onError` receives the original error. The child stays closed. Saving returns `invalid` with the child path until the parent leaves that visit. This prevents a restore from treating a rejected reply as a successful join.

Restoring starts fresh visits with the saved data. Supply services again. A pause preserves changes made since restore. A new visit starts from the model’s initial state. Timers restart with their full delay and active tasks run again, so durable writes need idempotency keys. A completed member contributes its saved result without starting work or emitting outputs again. See [tree persistence tests](tests/tree-persist.test.ts).

## Check the prototype

- `pnpm run check`: lint, typecheck, test, build, compile and run all README snippets against the packed tarball on TypeScript 5.9, 6.0, and 7.0, plus size, benchmark, authoring, and demo checks.
- `pnpm run size`: [bundle and tree-shaking measurements](DESIGN.md#what-each-import-includes) with framework peers external.
- `pnpm run benchmark --baseline` and `node scripts/authoring.mjs --baseline`: build and execute five minified consumers (`benchmarks/request.ts`, toggles, payment, autosave) across `14b14d6`, `c746100`, `e298929`, `ceb6286`, and the current checkout. The schema-free [cancellable request](benchmarks/request.ts) measures 3,556 gzip bytes (556 above the 3,000-byte target).
- [CORPUS.md](CORPUS.md#reproduce-a-case): offline inspector and 725 corpus replays.
