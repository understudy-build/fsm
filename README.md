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

For trusted records, declare fields once with `f.state<Fields>()`. A bare transition like `edit: "draft"` takes the destination fields. Use `f.to(destination, mapper)` to compute different fields or refuse a transition.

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

`f.refuse(reason)` rejects the transition without committing. `f.emit(data, output)` attaches one output or an ordered array to an `accepted` step. Actors require `onOutput` whenever a machine can emit, and deliver outputs after notifying subscribers.

Keep mappers synchronous and side-effect-free, because `can` runs them.

- A plain row like `closed: {}` drops the payload. A trusted row like `f.state<{ title?: string }>()({})` accepts either no argument or a record with an optional title.
- TypeScript checks fresh literals. A variable can carry extra fields. Trusted rows shallow-copy **all enumerable own fields** and set the destination `_tag` last. Use `f.state(({ title }: { title: string }) => ({ title }))` to select just the title. The machine reserves `_tag` for its discriminant.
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

## Infer a search request and result

The [city search](examples/city.ts) gets its public input from `loading` and its result from `ready`. Each search enters a fresh visit, so a late reply from Paris cannot replace the Lyon result.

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

A single bare `done` targeting `f.state<Fields>()` expects the service to resolve to those fields. Pure replay still uses `{ _tag: "lookup.done", value: { place: "LYON" } }`. Only the live service can settle its request.

A plain destination keeps the default result `void`. To map a primitive result into named fields, use `f.task<string>()({ done: f.to("ready", (_, place) => ({ place })), fail: "failed" })`. Projectors and schemas on bare task and timer destinations still read the latest **source state**. Use explicit mappers to extract fields from failures, finite result cases and ordered choices. Child and join completions still require a projector or schema to select their fields.

### Carry a single value

Use `f.value<T>()` for one string, number, boolean or null. Bound methods take the primitive itself. The stored state and replay event still have a named `value` field, so the wire format remains a tagged record. A direct task result uses the primitive too.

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

A named row such as `f.state<{ value: string }>()` still takes `{ value: "Paris" }`. Use named fields for records, multiple arguments and explicit projections. Both trusted forms erase their TypeScript types. Decode external data before sending it.

### Derive types from a machine

For a machine type `M`, these helpers add no runtime code.

| Type                             | Meaning                                                                                                                      |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `f.DataOf<M, K>`                 | Stored fields after parsing, a primitive for a value row, or `void` for a bare row. A group selects the union of its leaves. |
| `f.InputOf<M, K>`                | Entry fields before schema transforms. A group selects its initial leaf.                                                     |
| `f.ViewOf<M, K>`                 | A live view of a leaf or group, with public actions and declared children. Omit `K` for all leaves.                          |
| `f.ActorOf<M>`                   | The actor with the machine's public events and child handles.                                                                |
| `f.TasksOf<M>`, `f.TaskOf<M, N>` | All task bindings or one named service, including batch items and resource releases.                                         |
| `f.WatchOf<M, K>`                | The `run` function for an `f.across` watch over a leaf, group or union of leaves.                                            |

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

A task with `input: "team"` uses the selected team as its restart key. A stay that changes A to B aborts A and requests B. The profile and original deadline keep running. A completed job remains spent until its key changes, its owner exits, or the actor stops.

Keys compare with `Object.is`. A missing optional field selects `undefined`. Omitting `input` passes the full entry state and keeps one activation per visit. An explicit `key` overrides the default, so `key: () => 0` keeps a selected write in flight across edits. A relative timer declared with `f.after(ms, { key, next })` restarts on a stay only when that key changes. Task and timer names each need to be unique across the machine.

Object inputs compare by reference **after parsing**. A stay that passes the same plain record or array through a cloning schema keeps the reference when the parsed data is unchanged. A new object, even with equal fields, still replaces the request. If the city alone identifies the request, use `input: "query", key: ({ query }) => query.city`. The service still receives the parsed query. A new city cancels the old request.

### Use absolute time and debounce repeated input

`f.after` measures a duration from entry. `f.deadline` takes an absolute millisecond timestamp from the current state. Timestamps can include fractional milliseconds and must be finite and nonnegative. The clock uses `Date.now()` by default. Supply a clock with a numeric `now` getter and `schedule` to use a different time base. The simulator starts at zero.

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

The actor checks the next state’s work keys before committing. An invalid deadline or duplicate batch ID rejects the transition and leaves the current work intact.

A deadline fires once for a timestamp. Changing it on a stay replaces the timer. An overdue deadline runs on the next clock turn, including `advance(0)`. Re-entry starts fresh timers. A debounce starts on entry and resets on each accepted public input, even when the data repeats. Private updates that stay in the owner keep its due time. Resuming after a pause starts a fresh debounce delay and recalculates the time left until an absolute deadline. For a reset tied to one field, use `f.after(ms, { key, next })`.

## Settle a batch and follow automatic transitions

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

Bind `tasks.check` as `(id, { id, signal }) => Promise<number>`. The batch starts all items together. A rejection cancels the siblings and supplies `{ id, cause }`. Late replies cannot affect the next batch. The result is a serializable array of `{ id, value }` in selection order. An empty selection resolves once with `[]`. IDs must be distinct strings or safe integers.

For a list stored on the state, pass its field name in place of the array, as in `f.batch<number>()("ids", { done: "passed", fail: "failed" })`. A changed list or order replaces the batch. Equal IDs in the same order keep the pending items.

For computed IDs, use a selector. When you need result mappers, the second argument can be a function receiving `to` and `stay`. This lets TypeScript infer the ID type before checking the mappers. With an unannotated selector and an object of nested `f.to` calls, TypeScript can infer `unknown` for their arguments.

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

`f.when` tries rules in declaration order until one accepts. It repeats in each destination before publishing one commit or starting work. Rule names are local to each state. A refusal lets the next rule try and contributes no reason to the inferred `f.ReasonOf`. Outputs keep transition order. Initial rules settle before the first read and deliver outputs on first activation. A cycle or more than 1,000 automatic transitions throws before commit. The graph records automatic edges and verification covers them using the triggering event, or an empty trace at startup. They require no public action or replay input. TypeScript retains every possible destination since a predicate can fail.

## Release a resource on exit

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

Bind `tasks.reserve` to acquire the receipt and `tasks["reserve.release"]` to release it. Keep the receipt in its owning visit with a stay. Exiting that visit, changing the key, pausing work or stopping the actor aborts acquisition and releases any receipt. A late receipt goes straight to release with a fresh signal. The acquisition's `fail` handles a service rejection while active.

Pausing or stopping preserves the last domain state. A receipt copied into it records the last acquisition. It can outlive the resource, including in saved snapshots. Resuming starts a new acquisition. Use a fresh service confirmation before treating a saved receipt as active.

A release failure reaches `onError` as `f.ReleaseFailed` with `resource`, `receipt` and `cause`. Call `error.retry()` to repeat only that release. Each failure permits one retry. A second failure supplies a fresh error. The retry handle belongs to the running process, so save domain data separately if recovery must survive a reload.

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

With React `useMachine`, work starts on the first committed subscription. Strict Mode can replay that subscription without launching a second request or invalidating actions. Server and discarded renders start no work. Unmounting or changing the machine or key stops the owner and revokes its handles. Hiding an `<Activity>` stops work if the subscription is still absent at the next microtask. Showing it again starts fresh work at the last parent state.

For a shared actor, the first subscriber starts work. Removing the last subscriber cancels work by default without ending the current visit. `start()` pins work until `stop()`, which aborts even finishing tasks, clears listeners, and revokes captured methods while keeping the last state for a later restart. See [examples/auto-save-react.tsx](examples/auto-save-react.tsx) for remount text restoration.

### Narrow a live view

`view.is("uploading")` narrows the state, its fields, actions and children together. `view.can("cancel")` narrows to every row with a public cancel action. It checks method presence without running a guard, so the call can still return a refusal. TypeScript narrows only the method in `if (view.actions.cancel)`. Use `view.actions.cancel?.()` when absence is expected.

`view.match` requires one arm for each remaining state. After a leaf, group or action guard it only requires the matching alternatives. A negative guard excludes those alternatives. Pass `view.match(arms, { otherwise: rest => … })` for a partial match. The fallback receives a live view of exactly the states without a handler. You can narrow it again with `rest.is`, `rest.can` or `rest.match`. An undefined handler leaves its state to the fallback. Returning undefined from an installed handler completes the match. Each arm gets the current visit's methods and exact state. Children remain optional before mount, on a cold server render and after completion. Use `f.match(value, arms)` for a plain tagged value.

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

### React, Vue, Svelte and Solid

Each adapter exports `useMachine` and `useActor`. Both expose live views of declared children at every depth. A child commit refreshes the view even when its parent's state stays unchanged. Named manual slots appear on their owning `useMachine` view. Pass a selector to `useActor` to subscribe to a derived value instead.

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

## Nest states under a group

The [player](examples/player.ts) enters `active.buffering` on play. Its buffering timeout ends when playback starts. Declare a deadline, task, child or join beside `pause` to keep it alive across the group's leaves.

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

- A group can start in another group. Names resolve from the declaration's scope outward. Use the full path to target a leaf in another group. Dots separate path segments in a nested table. Flat tables still accept literal dots.
- A leaf handles an event before its parent. A refusal consumes the event. An inherited transition uses the scope where the parent declared it. Give work a distinct name along each path so a local event cannot cancel a parent task, deadline or child.
- Entering a leaf starts a new visit even when its tag is unchanged. The parent stays active while both leaves belong to it. Exiting the group releases its work and children. Tasks still follow their own input keys.
- Use `player.groups.active.matches(state)` for plain data or `view.is(player.groups.active)` to narrow a whole view. Runtime tags, replay, `view.match` arms, graph edges and snapshots use full leaf paths. Inside a parent declaration the mounting path is still unknown, so a mapper sees the common fields and a string tag.
- `f.history("active")` restores the last exited leaf and its stored fields. Before the first exit it follows the initial path. The event takes the initial leaf's usual input. History starts fresh work. It does not resume a timer or revive exited children.

### Migration notes

Existing group spreads keep their original tags. Moving a row into a nested group changes its tag, so migrate saved states and update match arms, workers and traces that name the leaf. Use inferred tables for nested groups. With history enabled, include the optional `_history` record in the persistence schema and validate its saved leaves by group path. For example, the player's optional `_history.active` holds a tagged buffering, playing or seeking leaf. See the [tree round-trip](tests/hierarchy.test.ts).

Remove redundant task keys that select the same field as `input`. Add an explicit constant key to preserve the old lifetime when a selected input changes during a write. Audit bare transitions to trusted rows with optional fields. They now copy supplied data. Use an explicit projector to drop extra fields, and update services or add a mapper where a direct `done` now expects a record.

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

The flat form `f.group(rows, common)` copies shared entries into each member row. A local handler always wins, even when it returns `refused`. Spread a group's `states` into another group to nest fallbacks. Target leaf states directly and use `open.matches(state)` to narrow a state to group members. Shared entries can include children and events. For a deadline spanning the group, use `watch: f.across([{ from: open.tags, run: (_, { after }) => after(60_000, "close") }])`.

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

When the last subscriber leaves an unpinned parent, the actor revokes child handles and cancels work. Resubscribing starts fresh handles at the latest child states and keeps finished results, including partial joins. React's component-owned session stays active during Strict Mode subscription replay. Calling `stop()` explicitly clears child positions. The next `start()` keeps the parent state and starts its children from scratch.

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
- `pnpm run benchmark --baseline` and `node scripts/authoring.mjs --baseline`: build and execute five minified consumers (`benchmarks/request.ts`, toggles, payment, autosave) across `14b14d6`, `c746100`, `e298929`, `ceb6286`, and the current checkout. See [bundle costs](DESIGN.md#what-each-import-includes) for the schema-free request and React examples.
- [CORPUS.md](CORPUS.md#reproduce-a-case): offline inspector and 725 corpus replays.
