# Typed state machines

`@local/fsm` gives each state in a TypeScript workflow its own actions and cancels outdated work when you leave that state.

## Run your first machine

This private TypeScript package ships as ESM. From `fsm-prototype/`, build it with Node 24 and pnpm 12.

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm pack --pack-destination artifacts
```

You can run the first example in this directory. For a separate app beside `fsm-prototype/`, install the tarball from the app directory.

```sh
pnpm add ../fsm-prototype/artifacts/local-fsm-0.1.0.tgz
```

Save this as `gallery.mts` and run `node gallery.mts`.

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

A **machine** defines transitions. An **actor** holds one instance’s current state. Share the gallery definition and create one actor per viewer.

A **visit** lasts from entry until exit. Opening a second photo starts another visit to `preview`. Use `viewer.at("preview")` to capture actions for the current photo. It returns `undefined` outside that state. Use `viewer.send("close")` to close whichever photo is open when the event runs.

Read `viewer.get()` for the initial view. `viewer.subscribe(render)` calls `render` on later commits and returns an unsubscribe function. Sending events works without `start()`.

[Validation](#validate-state-fields) · [Requests](#run-a-request-with-a-deadline) · [Concurrent tasks](#load-independent-data-together) · [Auto-save](#auto-save-while-the-user-keeps-typing) · [UI adapters](#choose-who-owns-the-work) · [Verification](#check-that-a-goal-stays-reachable) · [Simulation](#replay-a-schedule) · [Persistence](#restore-a-saved-workflow)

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

Use `next` for a known sequence. TypeScript allows `step(state, event)` only if every possible source state handles that event. Use `attempt` when the state and event arrive independently. All three compute a result without starting timers or requests.

## Carry data and refuse an action

For trusted data, `f.state<Fields>()(handlers)` types a row and `f.to(destination, mapper)` supplies its required fields. To use the destination name alone, give `f.state` a function that selects fields. In the gallery, both `open` actions require `{ file: string }` and copy only `file`. Here, `draft` and `pending` share the same title.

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

`f.refuse(reason)` stops the transition without a commit. An `accepted` result includes the new `state` and an `outputs` array. Use `f.emit` to attach one output or an ordered batch. The actor requires `onOutput` when a machine emits and delivers outputs after subscribers.

Keep mappers synchronous and free of side effects. Even `can` runs the decision.

- For a bare destination such as `edit: "draft"`, the projector receives the event. For a task outcome or timer, it receives the latest state of the visit. A type-only row such as `f.state<{ title?: string }>()` has no projector. A bare transition to that row takes no arguments and produces only `_tag`.
- Mappers in `f.to` and `f.stay` return the complete destination fields. Omitted fields disappear.
- TypeScript erases field types at runtime. Use [`f.schema`](#validate-state-fields) when the machine needs to check values.

## Validate state fields

Pass a synchronous [Standard Schema v1](https://standardschema.dev/schema) to `f.schema`. It returns a row builder just like `f.state`. Use a schema that takes and returns plain objects without `_tag`. All top-level output fields must be enumerable so the machine can copy them into state. Bundlers can omit the adapter when you use only `f.state<Fields>()` or `f.state(project)`.

Your app chooses the validator. The next example uses Zod 4 (`pnpm add zod`). The payment and autosave examples use Valibot (`pnpm add valibot`). Both are installed in this checkout.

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

The action takes the schema input. State readers, guards and tasks see the parsed output. Here `units` changes from a string to a number, and `gift` becomes a required boolean.

- A bare destination receives the event fields, or the latest source fields for a task or timer. The machine removes `_tag` before validation and sets the destination tag afterward. The schema decides whether to strip, keep or reject extra fields.
- `f.to`, `f.stay` and `f.emit` supply the destination schema's input. The machine parses it once per accepted decision. A refusal or skipped branch bypasses validation. Initial states and restored snapshots already contain output fields. [Decode untrusted snapshots](#restore-a-saved-workflow) before use.
- A failed check throws `f.ValidationError` with the original issues and paths. The current visit survives. Subscribers and output handlers receive nothing. A queued send or worker reply reports the error through `onError`. Use `f.refuse` for a typed business decision.
- Keep schemas synchronous and free of side effects. `can`, replay and verification also evaluate them. A validator that returns a promise triggers a `TypeError` and may already have started work. For asynchronous checks, use [`persist.decode`](#restore-a-saved-workflow) before dispatch. Send the decoded value to a row that accepts it directly to avoid transforming it twice.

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

The `invoice` row definition checks the invoice on entry and carries it into `confirming`, `paid`, `failed` or `expired`. In `idle`, `pay` names a public event. In `paying`, it names the task bound to `tasks.pay`. The task and timer generate private events `pay.done`, `pay.fail` and `deadline.after`. Pure transitions can replay them. The actor rejects attempts to send them from outside their owning task or timer.

The actor starts the bank request on entry to `paying`. Pass `signal` to a real request. Leaving `paying` cancels the deadline, aborts the request and discards late replies. Aborting a client request cannot undo a server commit.

Omit `input` to receive the entry state. Use `done` for a single success handler or `match` for an exhaustive set of outcomes. A thrown error or rejected promise reaches `fail` as `unknown`. The [full payment flow](examples/payment.ts) handles confirmation, redirect and failure.

The ten-second `f.after` deadline changes the payment state. The one-second signal only cancels the wait. `waitFor` never starts work and resolves immediately if the actor is already there. An abort rejects the wait with the signal’s reason. `stop()` rejects pending waits with `f.Stopped`.

## Load independent data together

The [account workflow](examples/account.ts) starts `profile` and `permissions` together. At 500 ms it shows a slow-loading hint. At 2,000 ms a shared deadline cancels unfinished work. Either reply can arrive first.

This snippet and the [quote simulation](#replay-a-schedule) import models from the repository's `examples/` directory. To use them in a separate app, copy [account.ts](examples/account.ts) and [quote.ts](examples/quote.ts) beside the snippets and replace `"../src/index.js"` with `"@local/fsm"` in those files.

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

Name tasks and timers with distinct row keys. Each task name and each timer name must be unique across the machine. A `key` selector restarts just that job when its value changes under `Object.is`. Use `after(ms, { key, next })` for a keyed timer. A selector must accept the fields of the row where you install it, including when you reuse a timer declared elsewhere. Selecting a service `input` alone does not restart the job. A completed job remains spent until its key changes, the state is entered again or the actor stops. An unfinished task can opt into `onUnsubscribe: "finish"` independently of its siblings.

## Auto-save while the user keeps typing

A new edit should restart the debounce timer. Once a write has started, keep that write alive and retain only the latest unsaved text.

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
        Drafts-->>Editor: Keep C for retry
        Editor->>Drafts: Retry
        Drafts->>Server: PUT C
    end
```

Save the model as `auto-save.ts`. The worker and React components below use TypeScript’s NodeNext import convention, so local imports end in `.js`.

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

- `edit: "editing"` starts a new visit and resets the timer. `f.stay` updates the current visit, so typing during a save leaves the request running.
- In `saving`, `v.InferInput<typeof fields>` gives `edit` the same payload as in `idle`. The saving schema checks both the in-flight and queued drafts. A failed write keeps the latest draft for retry.
- Only `f.skip` tries the next choice. The last choice must decide. Test for `undefined` because clearing the editor queues a valid empty string.

Save the worker as `auto-save-http.ts`. The endpoint accepts a plain-text PUT. Throw on a non-2xx response because `fetch` resolves even on HTTP errors.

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

To simulate retries, delays and cancellation without a server, run `pnpm run demo` in the checkout and open `artifacts/autosave.html`.

## Choose who owns the work

Use `useMachine` for a component that owns the workflow. With React installed, put this component beside the two files above. Keep the model outside the render function.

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

Changing the React hook’s `key` replaces the actor. The textarea’s `key` resets its text. A visible action can still be refused by a guard.

Use `useActor` when the document owns the workflow. Call `openDocument` once per document, share the actor with its readers and call `session.stop()` when the document closes.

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

To pause work between readers, omit `.start()` in `openDocument`.

Suppose the server is saving A and C is queued when the last editor closes.

| Owner                                      | After the last reader leaves                                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `useMachine(drafts, …)`                    | Abort A and discard C.                                                                                  |
| `useActor(session)` without `start()`      | Finish A because this task sets `onUnsubscribe: "finish"`. If A succeeds, wait for a reader to start C. |
| `useActor(session)` with `session.start()` | Finish A and start C on success, even with no readers.                                                  |

The first subscriber starts work. The last unsubscribe cancels it by default. `start()` keeps work running until `stop()`, which aborts even a finishing task, removes listeners and revokes captured methods. A shared actor retains its last state and can restart. The [complete React editors](examples/auto-save-react.tsx) restore the visible text on remount.

### React, Vue, Svelte and Solid

Install only the framework you use. Each adapter exports `useMachine` and `useActor`. Both expose a view with `state` and `actions`. With [named children](#read-a-child-from-usemachine), `useMachine` also exposes `children`. Pass a selector to `useActor` to read a single value instead.

| Import from                  | Read the view                                  | Edit the draft                           |
| ---------------------------- | ---------------------------------------------- | ---------------------------------------- |
| `@local/fsm/react`           | `editor`                                       | `editor.actions.edit({ draft })`         |
| `@local/fsm/vue`             | `editor.value` in setup, `editor` in templates | `editor.value.actions.edit({ draft })`   |
| `@local/fsm/svelte`          | `editor.current`                               | `editor.current.actions.edit({ draft })` |
| `@local/fsm/solid` (Solid 2) | `editor()`                                     | `editor().actions.edit({ draft })`       |

React selectors can capture props. An inline selector runs again on render. Use `useCallback` for expensive projections. Svelte caches by state reference. Components start work on mount. Vue also connects immediately inside a standalone `effectScope()`.

## Share handlers across states

Both editor screens can close. Define `close` once on a group and spread its rows into the machine. Save this as `editor.ts` alongside the auto-save files.

```ts
import * as f from "@local/fsm"

export const open = f.group(
  { writing: { preview: "preview" }, preview: { resume: "writing" } },
  { close: "closed" },
)
export const editor = f.machine("writing", {
  ...open.states,
  closed: { reopen: "writing" },
})
```

Spread a group's `states` into another group to nest it. A leaf handler wins over its nearest group, even when it refuses an event. The machine still has one flat set of state names. Target a leaf such as `writing`. Use `open.matches(state)` to narrow the state to the group's members.

A row's `f.after` starts on each visit. For one deadline across the whole group, add `{ from: open.tags, run: (_, { after }) => after(60_000, "close") }` to `watch: f.across([...])`. The timer starts on entry and stops on exit.

## Read a child from `useMachine`

Give a child a name with `as`. One `useMachine` call gives the editor its own actions and the draft's live `state` and `actions`. Switching to preview keeps the pending save. Closing either screen aborts it.

```tsx
import * as f from "@local/fsm"
import { useMachine } from "@local/fsm/react"
import { drafts } from "./auto-save.js"
import { draftWork } from "./auto-save-http.js"
import { editor, open } from "./editor.js"

export function Editor({ id }: { id: string }) {
  const save = f.child(drafts, { as: "draft", tasks: draftWork(id) })
  const { state, actions, children } = useMachine(editor, {
    key: id,
    watch: f.across([{ from: open.tags, run: save }]),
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

`children.draft` is `undefined` before mount, including server rendering, and after the child exits or finishes. Reopening creates a fresh draft. Old actions return `stale`. The [complete React editor](examples/editor-react.tsx) keeps the text visible when switching between a textarea and a preview.

Read the same child as `screen.value.children.draft` in Vue, `screen.current.children.draft` in Svelte or `screen().children.draft` in Solid. A child update refreshes the view even when the parent stays in the same state.

| Where you install the child                                           | How long it runs                           | How to read it            |
| --------------------------------------------------------------------- | ------------------------------------------ | ------------------------- |
| `work: f.on({ writing: save })`                                       | One visit to `writing`                     | `children.draft`          |
| `watch: f.across([{ from: open.tags, run: save }])`                   | Across writing and preview                 | `children.draft`          |
| `each: f.keyed({ keys: s => s.games, run: game })` with `as: "games"` | One child per continuously present game ID | `children.games?.get(id)` |

Give simultaneous children distinct names. Omit `as` for background work that only sends a result to the parent. In React, keep the child names and job structure fixed for a given machine key. New work uses callbacks from the latest committed render.

## Return a child result to its parent

Attach a child to `work` to run it for one visit. The keys in `done` say which child states finish the job. A handler can forward a bare event or map the child's fields into a parent event.

```ts
import * as f from "@local/fsm"

const price = f.state(({ amount }: { amount: number }) => ({ amount }))
const approval = f.machine("asking", {
  asking: { approve: "approved", reject: "denied" },
  approved: price({}),
  denied: {},
})
const checkout = f.machine("review", {
  review: { apply: "paid", cancel: "closed" },
  paid: price({}),
  closed: {},
})

const dialog = f.child(approval, {
  done: {
    approved: ({ amount }) => ({ _tag: "apply", amount }),
    denied: "cancel",
  },
})
const order = f.actor(checkout, { work: f.on({ review: dialog }) }).start()
dialog.get(order)?.at("asking")?.approve({ amount: 42 })
console.log(order.get()) // { _tag: "paid", amount: 42 }
order.stop()
```

The child delivers its final outputs, stops and sends the result through its parent's queue. Here, leaving `review` stops the dialog and discards any queued reply because `f.on` ties it to that visit. A captured action or `send` on an expired child returns `stale`. List a parent event in `internal` if only a worker should send it.

`f.child` takes the same work and output handlers as `f.actor`. It inherits the parent's clock and error handler. An `initial` function receives the entry state with `f.on` or `f.across`. With `each: f.keyed({ keys, run: games })`, it receives the key. Look up a keyed child with `games.get(board, id)`. Removing a key stops just that child.

`get` returns `undefined` before the child starts and after it stops. Pass a live child to `useActor` in any adapter. The parent owns its lifetime, so a reader can unmount without interrupting the work. See the [editor](examples/editor.ts) and [keyed scoreboard test](tests/child.test.ts).

## Manage streams and subscriptions

Use `f.task` for a promise. For progress, streams or subscriptions, bind a state worker with `work: f.on({ loading: run })`. It receives the entry state and `{ signal, get, send, after }`. Call `get()` for the latest fields after a `f.stay`. Return a cleanup function to release the resource on exit.

| Lifetime                               | Example in the checkout                                                                                                                  |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| One request that reports progress      | [Search](examples/search.ts) marks progress and results `internal` so only workers can send them to the actor.                           |
| Several states share a connection      | [Session tests](tests/actor.test.ts) use `watch` with a list of states in `from`. A changed `key` replaces the worker.                   |
| One subscription per visible item      | [Scoreboard](examples/scoreboards.ts) uses `each`. Removing and restoring a game invalidates the old feed even when the ID is identical. |
| Several edits can queue behind a write | [Document queue](examples/documents.ts) gives the pending edit and the active write separate lifetimes.                                  |

## Use existing state and event types

Use `f.machine<Contract>()({ initial, states, internal })` for an explicit protocol, as in [search](examples/search.ts). Define `state` and `event` with your own tagged unions or `f.Cases`. The contract can also specify `output` and `reason`. For a schema-backed row, the event contract supplies the input and the state contract describes its output.

The inferred form `f.machine({ initial, states, internal })` also accepts private worker events. Events listed in `internal` remain available to `step` and `attempt` for replay. Tasks and timers reserve their own replies automatically.

For inferred models, `f.StateOf<typeof model>` and `f.EventOf<typeof model>` recover those unions. `f.EventOf<typeof session>` excludes private replies. Use `f.ReasonOf` and `f.OutputOf` for the inferred refusal reasons and outputs.

## Diagnose a missing update

- `ignored` means the current state has no handler. `refused` means the handler rejected the action. `stale` means the captured method’s visit ended.
- A send inside a callback can return `queued`. The actor checks ownership again before delivery. Use `onStep` to see which events ran. `maxSteps` defaults to 10,000 synchronous attempts before `f.FeedbackLoop`.
- A direct mapper exception reaches the caller before commit. Unexpected worker and observer errors go to `onError` or throw in a microtask by default. A task rejection follows its `fail` transition.

## Check that a goal stays reachable

Archiving a draft can leave it with no path to publication. A `goal` check asks whether every reachable state still has a path to the goal.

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

`check.verify` explores decisions breadth first. Supply `events` for payloads and private outcomes such as `pay.done`, `pay.fail` and `deadline.after`. Check `uncovered` even when the result is `checked`. Missing samples or an exhausted budget return `limited`. The defaults are depth 32, 10,000 states and 100,000 attempts.

Add `invariants` to check states and `transitions` to check attempts, including refusals. A `broken` result includes the failing check and a replayable trace.

- `check.analyze` and `check.mermaid` show declared paths without evaluating guards.
- `check.virtualClock()` lets an actor test advance a deadline without sleeping. See the [quote tests](tests/quote.test.ts).
- `check.interleave` tries different orders of independent event streams while preserving order within each stream. A `different` result includes two replayable traces. See the [release race](CORPUS.md#callback-order-needs-a-witness).

`check.verify` and `check.interleave` ignore insertion order in maps and sets by default. Supply `key(state)` for custom classes or when iteration order affects behavior. Only merge states with the same possible futures and check results.

## Replay a schedule

Pure `verify`, `interleave` and `replay` can apply both failure and success to one request. They check the transition table. Use `simulate` to run a session with controlled services and virtual time. A handle only settles its own request once. A late call returns `false`.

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
console.log(order.get()) // { _tag: "priced", price: 12 }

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

After rejection, `order.pending` has no requests and `order.next` still points to the original deadline at 2,000 ms. Replay the commands with `simulate(checkout, order.trace)`. Each settlement identifies the exact request, so a reply from an earlier visit cannot settle its replacement.

The [quote example](examples/quote.ts) accepts zero, so the positive-price check fails. The shortest trace resolves one pending quote. `explore` tries sample events handled by the current row, answers for pending tasks and jumps to the next deadline. Add `advances` for smaller time steps or `lifecycle` to include pauses, resumes, starts and stops. A simulation starts with one subscriber. `pause()` removes it, `resume()` restores it and `start()` pins work until `stop()`.

One call to `advance` can deliver several timers. `explore` checks each delivery and tries pending replies, public events and sampled lifecycle actions before the next timer fires. A request started by a debounce can finish before a zero-delay timeout. If no action intervenes, timers with equal deadlines fire in registration order.

A `broken` result gives the virtual time in `now` and the number of delivered steps in `step`. An advance with `through` stops after that numbered step. Replay the `trace` to reach the failing state. Use `advance(0)` to run any remaining timers due at that instant.

The search keeps separate histories, even at equal states. It reports `limited` if depth (8) or schedules (10,000) prevent completion. `checked` covers the supplied samples only. Use real actor tests for arbitrary workers, watches, child sessions and native promise timing. Traces hold in-memory values, including errors.

## Restore a saved workflow

Use `import * as persist from "@local/fsm/persist"` to read untrusted data. For an incoming event, call `await persist.decode(schema, raw)`. It accepts a Standard Schema and returns `ok`, `invalid` with validation issues, or `schemaError` if the schema throws.

`persist.snapshot(schema)` produces a codec for versioned JSON. Await `codec.save(session.get())` and store the string from an `ok` result. When `await codec.restore(text)` returns `ok`, pass its `value` as the actor’s `initial` state. Starting the actor can repeat a request, so give durable writes an idempotency key.

The snapshot defaults are version 1 and a 1 MiB size limit. See the [persistence tests](tests/persist.test.ts) for migrations, custom encoders and typed failures.

## Check the prototype

Run `pnpm run check` to test the library and compile these snippets against the packed package on TypeScript 5.9, 6 and 7. `pnpm run size` measures [tree-shaking and bundle sizes](DESIGN.md#what-each-import-includes) with framework peers excluded. For the offline inspector and 725 replays, see the [corpus guide](CORPUS.md#reproduce-a-case).

Run `pnpm benchmark --baseline` to build and execute five minified consumers at `14b14d6`, `c746100`, `e298929`, `ceb6286` and in your checkout. The [cancellable request](benchmarks/request.ts) uses `f.state<{ body: string }>()` and omits the schema adapter. It measures 3,372 gzip bytes, 372 above the 3,000-byte target. After building, run `node scripts/authoring.mjs --baseline` to compare the complete payment and autosave examples across the same revisions.
