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
import * as p from "@local/fsm"

const gallery = p.machine("grid", {
  grid: { open: "preview" },
  preview: p.state({ file: "string" })({ open: "preview", close: "grid" }),
})

const viewer = p.actor(gallery)
viewer.send({ _tag: "open", file: "pier.jpg" })
const closePier = viewer.at("preview")?.close

viewer.send({ _tag: "open", file: "beach.jpg" })
console.log(closePier?.()) // { _tag: "stale" }
console.log(viewer.get()) // { file: "beach.jpg", _tag: "preview" }
```

A **machine** defines transitions. An **actor** holds one instance’s current state. Share the gallery definition and create one actor per viewer.

A **visit** lasts from entry until exit. Opening a second photo starts another visit to `preview`. Use `viewer.at("preview")` to capture actions for the current photo. It returns `undefined` outside that state. Use `viewer.send("close")` to close whichever photo is open when the event runs.

Read `viewer.get()` for the initial view. `viewer.subscribe(render)` calls `render` on later commits and returns an unsubscribe function. Sending events works without `start()`.

[Requests](#run-a-request-with-a-deadline) · [Auto-save](#auto-save-while-the-user-keeps-typing) · [UI adapters](#choose-who-owns-the-work) · [Verification](#check-that-a-goal-stays-reachable) · [Persistence](#restore-a-saved-workflow)

## Test a transition without an actor

```ts
import * as p from "@local/fsm"

const door = p.machine("locked", {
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

A named destination determines the event fields. In the gallery, both `open` methods require `{ file: string }` because `preview` stores a file.

Declare fields inline with `p.state(fields)(handlers)` when only one state uses them. Here, `draft` and `pending` share a title, so both use the same `article` definition. Use `p.to` when the destination needs data from the current state or a decision can fail.

```ts
import * as p from "@local/fsm"

const article = p.state({ title: "string" })
const review = p.machine(
  { _tag: "draft", title: "" },
  {
    draft: article({
      edit: "draft",
      submit: p.to("pending", (draft) => {
        const title = draft.title.trim()
        if (!title) return p.refuse("missing title")
        return p.emit({ title }, { _tag: "notify", title })
      }),
    }),
    pending: article({}),
  },
)

const post = p.actor(review, {
  onOutput: { notify: ({ title }) => console.log("Review requested for", title) },
})
console.log(post.send("submit")) // { _tag: "refused", reason: "missing title" }
post.send({ _tag: "edit", title: "Field notes" })
post.send("submit") // Review requested for Field notes
```

`p.refuse(reason)` stops the transition without a commit. An `accepted` result includes the new `state` and an `outputs` array. Use `p.emit` to attach one output or an ordered batch. The actor requires `onOutput` when a machine emits and delivers outputs after subscribers.

Keep mappers synchronous and free of side effects. Even `can` runs the decision.

- A named destination copies its declared fields from the event. For a task or timer, it copies them from the latest state of the visit.
- Mappers in `p.to` and `p.stay` return the complete destination fields. Omitted fields disappear.
- Shorthand transitions check required keys and primitive types. Write `"caption?"` for an optional field. Explicit `undefined` counts as absent. `p.field<T>()` supplies only a static type. [Decode external data](#restore-a-saved-workflow) before sending it.

## Run a request with a deadline

```ts
import * as p from "@local/fsm"

const invoice = p.state({ invoice: "string" })
const charge = p.request<"paid" | "challenged">()
const payment = p.machine("idle", {
  idle: { pay: "paying" },
  paying: invoice({
    cancel: "idle",
    [p.after]: [10_000, "expired"],
    [p.task]: charge({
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

const checkout = p.actor(payment, {
  work: {
    async paying(invoice, { signal }) {
      signal.throwIfAborted()
      return invoice === "inv-42" ? "challenged" : "paid"
    },
  },
})

try {
  checkout.start()
  checkout.at("idle")?.pay({ invoice: "inv-42" })
  const pending = await checkout.waitFor("confirming", { signal: AbortSignal.timeout(1_000) })
  console.log(pending.invoice) // inv-42
} finally {
  checkout.stop()
}
```

The actor runs the simulated bank request on entry to `paying`. Pass `signal` to a real request. Leaving `paying` cancels the deadline, aborts the request and discards late replies. Aborting a client request cannot undo a server commit.

Omit `input` to receive the entry state. Use `done` for a single success handler or `match` for an exhaustive set of outcomes. A thrown error or rejected promise reaches `fail` as `unknown`. The [full payment flow](examples/payment.ts) handles confirmation, redirect and failure.

The ten-second `[p.after]` deadline changes the payment state. The one-second signal only cancels the wait. `waitFor` never starts work and resolves immediately if the actor is already there. An abort rejects the wait with the signal’s reason. `stop()` rejects pending waits with `p.Stopped`.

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
import * as p from "@local/fsm"

const draft = p.state({ draft: "string" })
const save = draft.to("saving", ({ draft }) => ({ current: draft }))

export const drafts = p.machine("idle", {
  idle: { edit: "editing" },
  editing: draft({ edit: "editing", [p.after]: [1_500, save] }),
  saving: (on) =>
    on(p.state({ current: "string", "queued?": "string" }), {
      edit: p.stay(({ current }, { draft }) => ({ current, queued: draft })),
      [p.task]: {
        onUnsubscribe: "finish",
        done: [
          p.to("saving", ({ queued }) => (queued === undefined ? p.skip : { current: queued })),
          "idle",
        ],
        fail: p.to("failed", ({ current, queued }) => ({ draft: queued ?? current })),
      },
    }),
  failed: draft({ edit: "editing", retry: save }),
})
```

- `edit: "editing"` starts a new visit and resets the timer. `p.stay` updates the current visit, so typing during a save leaves the request running.
- `on(p.state(…), …)` declares the fields of `saving` and lets TypeScript infer the `edit` payload from `idle` and `editing`. At least one direct row must establish the input. The callback runs once when the machine is defined.
- Only `p.skip` tries the next choice. The last choice must decide. Test for `undefined` because clearing the editor queues a valid empty string.

Save the worker as `auto-save-http.ts`. The endpoint accepts a plain-text PUT. Throw on a non-2xx response because `fetch` resolves even on HTTP errors.

```ts
import type * as p from "@local/fsm"
import type { drafts } from "./auto-save.js"

export function draftWork(id: string): p.TasksOf<typeof drafts> {
  return {
    async saving({ current }, { signal }) {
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
  const { state, actions } = useMachine(drafts, { key: id, work: draftWork(id) })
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
import * as p from "@local/fsm"
import { useActor } from "@local/fsm/react"
import { drafts } from "./auto-save.js"
import { draftWork } from "./auto-save-http.js"

type Session = p.ActorOf<typeof drafts>

export function openDocument(id: string): Session {
  return p.actor(drafts, { work: draftWork(id) }).start()
}

export function SaveStatus({ session }: { session: Session }) {
  const status = useActor(session, (state) => state._tag)
  return <output>{status}</output>
}
```

The `Session` return type keeps private task and timer symbols out of the factory’s inferred declaration. To pause work between readers, omit `.start()` in `openDocument`.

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
import * as p from "@local/fsm"

export const open = p.group(
  { writing: { preview: "preview" }, preview: { resume: "writing" } },
  { close: "closed" },
)
export const editor = p.machine("writing", {
  ...open.states,
  closed: { reopen: "writing" },
})
```

Spread a group's `states` into another group to nest it. A leaf handler wins over its nearest group, even when it refuses an event. The machine still has one flat set of state names. Target a leaf such as `writing`. Use `open.matches(state)` to narrow the state to the group's members.

A row's `[p.after]` starts on each visit. For one deadline across the whole group, add `{ from: open.tags, run: (_, { after }) => after(60_000, "close") }` to `watch`. The timer starts on entry and stops on exit.

## Read a child from `useMachine`

Give a child a name with `as`. One `useMachine` call gives the editor its own actions and the draft's live `state` and `actions`. Switching to preview keeps the pending save. Closing either screen aborts it.

```tsx
import * as p from "@local/fsm"
import { useMachine } from "@local/fsm/react"
import { drafts } from "./auto-save.js"
import { draftWork } from "./auto-save-http.js"
import { editor, open } from "./editor.js"

export function Editor({ id }: { id: string }) {
  const save = p.child(drafts, { as: "draft", work: draftWork(id) })
  const { state, actions, children } = useMachine(editor, {
    key: id,
    watch: [{ from: open.tags, run: save }],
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

| Where you install the child                                  | How long it runs                           | How to read it            |
| ------------------------------------------------------------ | ------------------------------------------ | ------------------------- |
| `work: { writing: save }`                                    | One visit to `writing`                     | `children.draft`          |
| `watch: [{ from: open.tags, run: save }]`                    | Across writing and preview                 | `children.draft`          |
| `each: { keys: s => s.games, run: game }` with `as: "games"` | One child per continuously present game ID | `children.games?.get(id)` |

Give simultaneous children distinct names. Omit `as` for background work that only sends a result to the parent. In React, keep the child names and job structure fixed for a given machine key. New work uses callbacks from the latest committed render.

## Return a child result to its parent

Attach a child to `work` to run it for one visit. The keys in `done` say which child states finish the job. A handler can forward a bare event or map the child's fields into a parent event.

```ts
import * as p from "@local/fsm"

const price = p.state({ amount: "number" })
const approval = p.machine("asking", {
  asking: { approve: "approved", reject: "denied" },
  approved: price({}),
  denied: {},
})
const checkout = p.machine("review", {
  review: { apply: "paid", cancel: "closed" },
  paid: price({}),
  closed: {},
})

const dialog = p.child(approval, {
  done: {
    approved: ({ amount }) => ({ _tag: "apply", amount }),
    denied: "cancel",
  },
})
const order = p.actor(checkout, { work: { review: dialog } }).start()
dialog.get(order)?.at("asking")?.approve({ amount: 42 })
console.log(order.get()) // { _tag: "paid", amount: 42 }
order.stop()
```

The child delivers its final outputs, stops and sends the result through its parent's queue. Leaving the parent visit cancels pending replies and stops all descendants. A captured action or `send` on an expired child returns `stale`. Mark a parent event `internal` in an explicit contract if only a worker should send it.

`p.child` takes the same work and output handlers as `p.actor`. It inherits the parent's clock and error handler. Its `initial` option also accepts a function of the entry state, or of the key when used as `each.run`. With a standalone actor, look up a keyed child with `games.get(board, id)`. Removing a key stops just that child.

`get` returns `undefined` before the child starts and after it stops. Pass a live child to `useActor` in any adapter. The parent owns its lifetime, so a reader can unmount without interrupting the work. See the [editor](examples/editor.ts) and [keyed scoreboard test](tests/child.test.ts).

## Manage streams and subscriptions

Use `[p.task]` for one promise per visit. For progress, streams or subscriptions, give a row without `[p.task]` a `work` function. It receives the entry state and `{ signal, get, send, after }`. Call `get()` for the latest fields after a `p.stay`. Return a cleanup function to release the resource on exit.

| Lifetime                               | Example in the checkout                                                                                                                  |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| One request that reports progress      | [Search](examples/search.ts) marks progress and results `internal` so only workers can send them to the actor.                           |
| Several states share a connection      | [Session tests](tests/actor.test.ts) use `watch` with a list of states in `from`. A changed `key` replaces the worker.                   |
| One subscription per visible item      | [Scoreboard](examples/scoreboards.ts) uses `each`. Removing and restoring a game invalidates the old feed even when the ID is identical. |
| Several edits can queue behind a write | [Document queue](examples/documents.ts) gives the pending edit and the active write separate lifetimes.                                  |

## Use existing state and event types

Use `p.machine<Contract>()({ initial, states, internal })` for an explicit protocol. Define `state` and `event` in the contract with your own tagged unions or `p.Cases`. Supply mappers for destinations with data. Events listed in `internal` remain available to `step` and `attempt` for replay.

For inferred models, `p.StateOf<typeof model>` and `p.EventOf<typeof model>` recover those unions. `p.EventOf<typeof session>` excludes private replies. Use `p.ReasonOf` and `p.OutputOf` for the inferred refusal reasons and outputs.

## Diagnose a missing update

- `ignored` means the current state has no handler. `refused` means the handler rejected the action. `stale` means the captured method’s visit ended.
- A send inside a callback can return `queued`. The actor checks ownership again before delivery. Use `onStep` to see which events ran. `maxSteps` defaults to 10,000 synchronous attempts before `p.FeedbackLoop`.
- A direct mapper exception reaches the caller before commit. Unexpected worker and observer errors go to `onError` or throw in a microtask by default. A task rejection follows its `fail` transition.

## Check that a goal stays reachable

Archiving a draft can leave it with no path to publication. A `goal` check asks whether every reachable state still has a path to the goal.

```ts
import * as p from "@local/fsm"
import * as check from "@local/fsm/verify"

const review = p.machine("draft", {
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

`check.verify` explores decisions breadth first. Supply `events` for payloads and private outcomes such as `paying.done`, `paying.fail` and `paying.after`. Check `uncovered` even when the result is `checked`. Missing samples or an exhausted budget return `limited`. The defaults are depth 32, 10,000 states and 100,000 attempts.

Add `invariants` to check states and `transitions` to check attempts, including refusals. A `broken` result includes the failing check and a replayable trace.

- `check.analyze` and `check.mermaid` show declared paths without evaluating guards.
- `check.virtualClock()` lets an actor test advance a deadline without sleeping. See the [quote tests](tests/quote.test.ts).
- `check.interleave` tries different orders of independent event streams while preserving order within each stream. A `different` result includes two replayable traces. See the [release race](CORPUS.md#callback-order-needs-a-witness).

`check.verify` and `check.interleave` ignore insertion order in maps and sets by default. Supply `key(state)` for custom classes or when iteration order affects behavior. Only merge states with the same possible futures and check results.

## Restore a saved workflow

Use `import * as persist from "@local/fsm/persist"` to read untrusted data. For an incoming event, call `await persist.decode(schema, raw)`. It accepts a Standard Schema and returns `ok`, `invalid` with validation issues, or `schemaError` if the schema throws.

`persist.snapshot(schema)` produces a codec for versioned JSON. Await `codec.save(session.get())` and store the string from an `ok` result. When `await codec.restore(text)` returns `ok`, pass its `value` as the actor’s `initial` state. Starting the actor can repeat a request, so give durable writes an idempotency key.

The snapshot defaults are version 1 and a 1 MiB size limit. See the [persistence tests](tests/persist.test.ts) for migrations, custom encoders and typed failures.

## Check the prototype

Run `pnpm run check` to test the library and compile these snippets against the packed package on TypeScript 5.9, 6 and 7. `pnpm run size` measures [tree-shaking and bundle sizes](DESIGN.md#what-each-import-includes) with framework peers excluded. For the offline inspector and 725 replays, see the [corpus guide](CORPUS.md#reproduce-a-case).
