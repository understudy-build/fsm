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
import { actor, machine, state } from "@local/fsm"

const photo = state({ file: "string" })
const gallery = machine("grid", {
  grid: { open: "preview" },
  preview: photo({ open: "preview", close: "grid" }),
})

const viewer = actor(gallery)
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
import { machine } from "@local/fsm"

const door = machine("locked", {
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

A named destination determines the event fields. In the gallery, both `open` methods require `{ file: string }` because `preview` stores a file. Use `to` when the destination needs data from the current state or a decision can fail.

```ts
import { actor, emit, machine, refuse, state, to } from "@local/fsm"

const article = state({ title: "string" })
const review = machine(
  { _tag: "draft", title: "" },
  {
    draft: article({
      edit: "draft",
      submit: to("pending", (draft) => {
        const title = draft.title.trim()
        if (!title) return refuse("missing title")
        return emit({ title }, { _tag: "notify", title })
      }),
    }),
    pending: article({}),
  },
)

const post = actor(review, {
  onOutput: { notify: ({ title }) => console.log("Review requested for", title) },
})
console.log(post.send("submit")) // { _tag: "refused", reason: "missing title" }
post.send({ _tag: "edit", title: "Field notes" })
post.send("submit") // Review requested for Field notes
```

`refuse(reason)` stops the transition without a commit. An `accepted` result includes the new `state` and an `outputs` array. Use `emit` to attach one output or an ordered batch. The actor requires `onOutput` when a machine emits and delivers outputs after subscribers.

Keep mappers synchronous and free of side effects. Even `can` runs the decision.

- A named destination copies its declared fields from the event. For a task or timer, it copies them from the latest state of the visit.
- Mappers in `to` and `stay` return the complete destination fields. Omitted fields disappear.
- Shorthand transitions check required keys and primitive types. Write `"caption?"` for an optional field. Explicit `undefined` counts as absent. `field<T>()` supplies only a static type. [Decode external data](#restore-a-saved-workflow) before sending it.

## Run a request with a deadline

```ts
import { actor, after, machine, request, state, task } from "@local/fsm"

const invoice = state({ invoice: "string" })
const charge = request<"paid" | "challenged">()
const payment = machine("idle", {
  idle: { pay: "paying" },
  paying: invoice({
    cancel: "idle",
    [after]: [10_000, "expired"],
    [task]: charge({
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

const checkout = actor(payment, {
  work: {
    async paying(invoice, { signal }) {
      signal.throwIfAborted()
      return invoice === "inv-42" ? "challenged" : "paid"
    },
  },
}).start()

try {
  checkout.at("idle")?.pay({ invoice: "inv-42" })
  const pending = await checkout.waitFor("confirming", { signal: AbortSignal.timeout(1_000) })
  console.log(pending.invoice) // inv-42
} finally {
  checkout.stop()
}
```

The actor runs the simulated bank request on entry to `paying`. Pass `signal` to a real request. Leaving `paying` cancels the deadline, aborts the request and discards late replies. Aborting a client request cannot undo a server commit.

Omit `input` to receive the entry state. Use `done` for a single success handler or `match` for an exhaustive set of outcomes. A thrown error or rejected promise reaches `fail` as `unknown`. The [full payment flow](examples/payment.ts) handles confirmation, redirect and failure.

The ten-second `[after]` deadline changes the payment state. The one-second signal only cancels the wait. `waitFor` never starts work and resolves immediately if the actor is already there. An abort rejects the wait with the signal’s reason. `stop()` rejects pending waits with `Stopped`.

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
import { after, machine, skip, state, stay, task, to } from "@local/fsm"

const draft = state({ draft: "string" })
const writing = state({ current: "string", "queued?": "string" })
const save = draft.to("saving", ({ draft }) => ({ current: draft }))

export const drafts = machine("idle", {
  idle: { edit: "editing" },
  editing: draft({ edit: "editing", [after]: [1_500, save] }),
  saving: (on) =>
    on(writing, {
      edit: stay(({ current }, { draft }) => ({ current, queued: draft })),
      [task]: {
        onUnsubscribe: "finish",
        done: [
          to("saving", ({ queued }) => (queued === undefined ? skip : { current: queued })),
          "idle",
        ],
        fail: to("failed", ({ current, queued }) => ({ draft: queued ?? current })),
      },
    }),
  failed: draft({ edit: "editing", retry: save }),
})
```

- `edit: "editing"` starts a new visit and resets the timer. `stay` updates the current visit, so typing during a save leaves the request running.
- `on(writing, …)` lets TypeScript infer `edit` from the other rows. At least one direct row must establish the input. The callback runs once when the machine is defined.
- Only `skip` tries the next choice. The last choice must decide. Test for `undefined` because clearing the editor queues a valid empty string.

Save the worker as `auto-save-http.ts`. The endpoint accepts a plain-text PUT. Throw on a non-2xx response because `fetch` resolves even on HTTP errors.

```ts
import type { TasksOf } from "@local/fsm"
import type { drafts } from "./auto-save.js"

export function draftWork(id: string): TasksOf<typeof drafts> {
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
import { actor, type ActorOf } from "@local/fsm"
import { useActor } from "@local/fsm/react"
import { drafts } from "./auto-save.js"
import { draftWork } from "./auto-save-http.js"

type Session = ActorOf<typeof drafts>

export function openDocument(id: string): Session {
  return actor(drafts, { work: draftWork(id) }).start()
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

Install only the framework you use. Each adapter exports `useMachine` and `useActor`. Both expose a view with `state` and `actions`. Pass a selector to `useActor` to read a single value instead.

| Import from                  | Read the view                                  | Edit the draft                           |
| ---------------------------- | ---------------------------------------------- | ---------------------------------------- |
| `@local/fsm/react`           | `editor`                                       | `editor.actions.edit({ draft })`         |
| `@local/fsm/vue`             | `editor.value` in setup, `editor` in templates | `editor.value.actions.edit({ draft })`   |
| `@local/fsm/svelte`          | `editor.current`                               | `editor.current.actions.edit({ draft })` |
| `@local/fsm/solid` (Solid 2) | `editor()`                                     | `editor().actions.edit({ draft })`       |

React selectors can capture props. An inline selector runs again on render. Use `useCallback` for expensive projections. Svelte caches by state reference. Components start work on mount. Vue also connects immediately inside a standalone `effectScope()`.

## Manage streams and subscriptions

Use `[task]` for one promise per visit. For progress, streams or subscriptions, give a row without `[task]` a `work` function. It receives the entry state and `{ signal, get, send, after }`. Call `get()` for the latest fields after a `stay`. Return a cleanup function to release the resource on exit.

| Lifetime                               | Example in the checkout                                                                                                                  |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| One request that reports progress      | [Search](examples/search.ts) marks progress and results `internal` so only workers can send them to the actor.                           |
| Several states share a connection      | [Session tests](tests/actor.test.ts) use `watch` with a list of states in `from`. A changed `key` replaces the worker.                   |
| One subscription per visible item      | [Scoreboard](examples/scoreboards.ts) uses `each`. Removing and restoring a game invalidates the old feed even when the ID is identical. |
| Several edits can queue behind a write | [Document queue](examples/documents.ts) gives the pending edit and the active write separate lifetimes.                                  |

## Use existing state and event types

Use `machine<Contract>()({ initial, states, internal })` for an explicit protocol. Define `state` and `event` in the contract with your own tagged unions or `Cases`. Supply mappers for destinations with data. Events listed in `internal` remain available to `step` and `attempt` for replay.

For inferred models, `StateOf<typeof model>` and `EventOf<typeof model>` recover those unions. `EventOf<typeof session>` excludes private replies. Use `ReasonOf` and `OutputOf` for the inferred refusal reasons and outputs.

## Diagnose a missing update

- `ignored` means the current state has no handler. `refused` means the handler rejected the action. `stale` means the captured method’s visit ended.
- A send inside a callback can return `queued`. The actor checks ownership again before delivery. Use `onStep` to see which events ran. `maxSteps` defaults to 10,000 synchronous attempts before `FeedbackLoop`.
- A direct mapper exception reaches the caller before commit. Unexpected worker and observer errors go to `onError` or throw in a microtask by default. A task rejection follows its `fail` transition.

## Check that a goal stays reachable

Archiving a draft can leave it with no path to publication. A `goal` check asks whether every reachable state still has a path to the goal.

```ts
import { machine } from "@local/fsm"
import { replay, verify } from "@local/fsm/verify"

const review = machine("draft", {
  draft: { submit: "pending" },
  pending: { approve: "published", reject: "draft", archive: "archived" },
  archived: {},
  published: {},
})

const result = verify(review, { goal: (state) => state._tag === "published" })
if (result._tag === "stranded") {
  const steps = replay(review, result.trace)
  console.log(steps.map(({ event }) => event._tag)) // ["submit", "archive"]
}
```

`verify` explores decisions breadth first. Supply `events` for payloads and private outcomes such as `paying.done`, `paying.fail` and `paying.after`. Check `uncovered` even when the result is `checked`. Missing samples or an exhausted budget return `limited`. The defaults are depth 32, 10,000 states and 100,000 attempts.

Add `invariants` to check states and `transitions` to check attempts, including refusals. A `broken` result includes the failing check and a replayable trace.

- `analyze` and `mermaid` show declared paths without evaluating guards.
- `virtualClock()` lets an actor test advance a deadline without sleeping. See the [quote tests](tests/quote.test.ts).
- `interleave` tries different orders of independent event streams while preserving order within each stream. A `different` result includes two replayable traces. See the [release race](CORPUS.md#callback-order-needs-a-witness).

`verify` and `interleave` ignore insertion order in maps and sets by default. Supply `key(state)` for custom classes or when iteration order affects behavior. Only merge states with the same possible futures and check results.

## Restore a saved workflow

Use `await decode(schema, raw)` from `@local/fsm/persist` for untrusted events. It accepts a Standard Schema and returns `ok`, `invalid` with validation issues, or `schemaError` if the schema throws.

`snapshot(schema)` produces a codec for versioned JSON. Await `codec.save(session.get())` and store the string from an `ok` result. When `await codec.restore(text)` returns `ok`, pass its `value` as the actor’s `initial` state. Starting the actor can repeat a request, so give durable writes an idempotency key.

The snapshot defaults are version 1 and a 1 MiB size limit. See the [persistence tests](tests/persist.test.ts) for migrations, custom encoders and typed failures.

## Check the prototype

Run `pnpm run check` to test the library and compile these snippets against the packed package on TypeScript 5.9, 6 and 7. `pnpm run size` measures [tree-shaking and bundle sizes](DESIGN.md#what-each-import-includes) with framework peers excluded. For the offline inspector and 725 replays, see the [corpus guide](CORPUS.md#reproduce-a-case).
