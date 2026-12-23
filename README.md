# @local/fsm

`@local/fsm` manages a screen's states, per-state data, and async work in TypeScript so a late response or stale click can never corrupt a newer screen.

Know XState v5 / v6? Start with [Coming from XState](docs/from-xstate.md) for the translation map plus [type-safety, Standard Schema, and bundle-size comparisons](docs/from-xstate.md#why-localfsm-over-xstate-v5).

## Install

This package is private. From the repository root, use Node 24 and pnpm 12:

```sh
pnpm install --frozen-lockfile
pnpm run build
```

For a separate app, [install the local archive](docs/development.md#install-in-another-app).

## Run a search

A state machine lists the named states a screen can be in, what events each state accepts, and what async work runs while that state is active.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> loading: search
  loading --> loading: search (restarts lookup)
  loading --> idle: cancel
  loading --> ready: lookup done
  loading --> failed: lookup fail / timeout
  ready --> loading: search
  ready --> ready: save (stays)
  failed --> loading: search
```

Save this as `search.mts` in the repository root and run `node search.mts` (works offline):

```ts
import * as f from "@local/fsm"

// First argument is the initial state; second is a map of stateName -> events and async work.
// There is no shared global context: each state declares only the data it owns.
const search = f.machine("idle", {
  // Bare target "loading" accepts loading's data ({ city: string }) as the event payload.
  idle: { search: "loading" },

  // f.state<Data>()({ ... }) declares data for this state.
  // The empty ()() is a TypeScript workaround so TS can check state names in the object.
  loading: f.state<{ city: string }>()({
    // Re-entering the same state requires f.to("loading") (XState's reenter: true).
    // This cancels running work and starts it over. A bare "loading" here will not compile.
    search: f.to("loading"),
    cancel: "idle",
    // Like XState invoke + fromPromise: runs on entry, restarts if city changes, aborts on exit.
    lookup: f.task({ input: "city", done: "ready", fail: "failed" }),
    // Like XState after: fires after 10s, cancels automatically when leaving or re-entering.
    timeout: f.after(10_000, "failed"),
  }),

  ready: f.state<{ place: string; saved?: boolean }>()({
    search: "loading",
    // f.stay(...) updates ready's data in place without restarting tasks or timers (like XState assign).
    // Calling f.stay() with no function stores the event payload directly.
    save: f.stay(({ place }) => ({ place, saved: true })),
  }),

  failed: { search: "loading" },
})

const places = new Map([
  ["Paris", "Eiffel Tower"],
  ["Lyon", "Fourvière"],
])

// f.actor starts immediately (no .start() call). TypeScript requires every declared task.
const app = f.actor(search, {
  tasks: {
    // Return type is inferred from the `done` state (`ready` -> { place: string }).
    async lookup(city) {
      return { place: places.get(city) ?? "No match" }
    },
  },
})

// Every send returns a step with status + awaitable promises for any tasks it can start.
const paris = app.view.send.search({ city: "Paris" })
console.log(paris.status) // accepted
console.log(app.get()) // { state: "loading", data: { city: "Paris" } }

// Re-entering loading aborts Paris's lookup and drops any late reply.
const lyon = app.view.send.search({ city: "Lyon" })
console.log(await paris.tasks.lookup) // { status: "cancelled" }
console.log(await lyon.tasks.lookup) // { status: "done", value: { place: "Fourvière" } }

// Only `ready` has `save`, so narrow view.state first (bare app.view.send.save() will not compile).
const { view } = app
if (view.state === "ready") view.send.save()
console.log(app.get()) // { state: "ready", data: { place: "Fourvière", saved: true } }

// Optional chaining ?.() safely does nothing when the current state does not accept the event.
app.view.send.cancel?.()
app.stop()
```

In React, `const view = useMachine(search, { tasks })` replaces `f.actor` and re-renders on every state change.

Four rules govern every machine:

1. **States accept only the events they list.** On an unnarrowed `view`, events not shared by every state are optional (`view.send.cancel?.()`). Check `if (view.state === "loading")` to call them directly, or render `{view.send.cancel && <button>Cancel</button>}` so unavailable buttons disappear automatically.
2. **Work belongs to its state.** Tasks and timers start on entry and stop on exit or re-entry. Task promises never reject: a thrown error follows the `fail` route and resolves the promise with `{ status: "failed", error }` (use [`onError`](docs/work.md#log-failures) to log failures in one place).
3. **A view belongs to one entry (visit) of its state.** Once that state is left or re-entered, calling `send` on an old `view` returns `{ status: "stale" }` and [changes nothing](docs/api.md#reject-stale-clicks). Always read `app.view` again after a transition; UI hooks give you a fresh `view` on every render.
4. **Types are compile-time only.** `f.state<T>()` checks TypeScript types without runtime parsing. For untrusted form or server input, [declare the state with `f.schema`](docs/persistence.md#validate-state-fields). For a state with data and no events, write `f.state<T>()` with no second call. When a task's `done` uses a function instead of a bare state name, pass the return type explicitly: `f.task<Place>()({ ... })`.

## Build a form in React

Every event moves the machine in one of three ways:

| Write                       | What happens                                                                                                                               | XState v5 equivalent           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| `"saved"`                   | Move to `saved`, storing the event payload if `saved` declares data                                                                        | `target: "saved"` + `assign`   |
| `f.to("saving", transform)` | Move to `saving` with the data returned by `transform`                                                                                     | `target: "saving"` + `assign`  |
| `f.stay(transform)`         | Stay in the current state with new data; running work continues (unless its `input` changes). `f.stay()` stores the event payload directly | Targetless / internal `assign` |

To restart the current state's work, write `f.to("sameState")` (like `search` above). A bare state name pointing to itself is a compile error so you cannot accidentally mix up restarting and staying ([details](docs/api.md#re-enter-or-stay)).

```tsx
// post-form.tsx
import * as f from "@local/fsm"
import { useMachine } from "@local/fsm/react"
import { z } from "zod" // Valibot, ArkType, or any Standard Schema v1 library works too

// Standard Schema v1 validator: trims the title and enforces a non-empty string at runtime.
const validTitle = z.string().trim().min(1)

// Initial state carries starting data as { state, data } because draft declares data.
export const post = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: f.state<{ title: string; error?: string }>()({
      // f.stay() with no function replaces draft's data with the event payload.
      edit: f.stay(),
      // Branches run top to bottom. Return f.skip to fall through to the next branch.
      submit: [
        f.to("saving", ({ title }) => (title.trim() ? title : f.skip)),
        f.stay(({ title }) => ({ title, error: "Add a title" })),
      ],
    }),
    // f.schema(validator) parses and transforms data entering this state (here trimming `title`).
    // Invalid payloads throw f.ValidationError before the transition commits.
    saving: f.schema(validTitle)({
      save: f.task({
        done: "saved",
        // Failed save returns to draft with the title intact and an error message.
        fail: f.to("draft", (title) => ({ title, error: "The post was not saved" })),
      }),
    }),
    saved: {},
  },
)

type Props = { save: f.TaskOf<typeof post, "save">; onSaved: () => void }

export function PostForm({ save, onSaved }: Props) {
  // Starts on mount and stops on unmount. Inline tasks stay fresh without restarting work.
  const view = useMachine(post, { tasks: { save } })
  if (view.state !== "draft") return <output>{view.state}</output>

  // Narrowing view.state === "draft" guarantees view.data has title/error and send has edit/submit.
  const { data, send } = view
  async function submit() {
    // Wait for the save task started by this click. Never rejects; resolves with status.
    const save = await send.submit().tasks.save
    if (save.status === "done") onSaved()
  }
  return (
    <>
      <input
        aria-label="Title"
        value={data.title}
        onChange={(event) => send.edit({ title: event.currentTarget.value })}
      />
      <button onClick={submit}>Save</button>
      <output>{data.error}</output>
    </>
  )
}
```

Keep screen state (like validation errors) inside state `data` so an `edit` clears it automatically and a failed save returns to `draft` with the title intact. Use `await send.<event>().tasks.<name>` for one-off caller side effects like `onSaved()`.

When every state renders a different UI, `view.match` enforces exhaustiveness at compile time — adding a new state later flags every component that needs an arm:

```tsx
import type * as f from "@local/fsm"
import type { post } from "./post-form.js"

export function PostStatus({ view }: { view: f.ViewOf<typeof post> }) {
  return view.match({
    draft: ({ data }) => <p>{data.error ?? "Draft"}</p>,
    saving: ({ data }) => <p>Saving {data}</p>,
    saved: () => <p>Saved</p>,
  })
}
```

To keep work alive after a component unmounts, [create a shared actor and read it with `useActor`](docs/frameworks.md#share-an-actor-across-screens). Vue, Svelte, and Solid ship [the same two hooks](docs/frameworks.md).

## Validate state with Standard Schema

`f.state<T>()` checks TypeScript types only. Swap it for `f.schema(validator)` with any synchronous [Standard Schema v1](https://standardschema.dev/schema) library (Zod, Valibot, ArkType, and others) to parse, transform, and reject untrusted data at the state boundary — as `saving` does above:

```ts
import * as f from "@local/fsm"
import { z } from "zod" // Valibot, ArkType, or any Standard Schema v1 library works the same way

const form = f.machine("empty", {
  empty: { submit: "ready" },
  // Event accepts `{ price: string }`; state stores parsed `{ price: number }`.
  ready: f.schema(z.strictObject({ price: z.string().regex(/^\d+$/).transform(Number) }))({
    reset: "empty",
  }),
})

const app = f.actor(form)
app.view.send.submit?.({ price: "25" })
console.log(app.get()) // { state: "ready", data: { price: 25 } }

app.view.send.reset?.()
try {
  // Invalid input throws f.ValidationError and leaves the state unchanged.
  app.view.send.submit?.({ price: "free" })
} catch (error) {
  if (error instanceof f.ValidationError) console.log(error.issues[0]?.path) // ["price"]
}
```

Unchanged fields keep their reference across `f.stay` (so selectors and keyed tasks do not restart), and [`@local/fsm/persist`](docs/persistence.md) reuses your `f.schema` validators automatically for versioned JSON snapshots.

## Ask a machine what it does

`explain` prints a plain-English summary of any machine without running it, or diagnoses why a running screen ignored a click:

```ts
import * as f from "@local/fsm"
import { explain } from "@local/fsm/inspect"

const translator = f.machine("empty", {
  empty: { write: "translating" },
  translating: f.state<{ text: string; formal: boolean }>()({
    write: f.stay(),
    clear: "empty",
    // Restarts only when `text` changes; toggling `formal` leaves translate running.
    translate: f.task({ input: "text", done: "shown", fail: "empty" }),
  }),
  shown: f.state<string>()({ write: "translating" }),
})
console.log(explain(translator))
```

```text
Starts in empty.

empty
  write  → translating, stores the data of the event, starts translate

translating
  write      stays in translating, stores the data of the event
  clear      → empty
  translate  task, starts on entry with "text", and starts over when "text" changes
    done     → shown
    fail     → empty

shown
  write  → translating, stores the data of the event, starts translate

A state takes no event that it does not list.
Leaving a state, or entering it again, stops its work. Late replies and clicks from before do nothing.
```

In development, pass a live view (`explain(view)`) to see what it is waiting for, or wrap a send (`explain(view.send.clear())`) to see [why a click did nothing](docs/inspection.md). To view live diagrams over your running app, simulate events on a copy, and edit the TypeScript source from the diagram, [add one line to your entry file](docs/visual.md).

## Await only what you need

When one send starts multiple tasks (say `profile`, `permissions`, and `audit`), pick how much to wait for:

| What the caller needs                  | Code                                                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Whether the event was accepted         | `send.load(account).status` (`"accepted"`, `"refused"`, or `"stale"`)                                  |
| One task as soon as it finishes        | `await send.load(account).tasks.profile`                                                               |
| Two tasks while a third keeps running  | `const { profile, permissions } = send.load(account).tasks; await Promise.all([profile, permissions])` |
| Every task outcome, keyed by task name | `await send.load(account).settled`                                                                     |

See [awaiting parallel tasks](docs/work.md#await-a-subset-of-tasks) or [waiting across multiple states](docs/workflows.md#follow-a-payment-through-confirmation).

## Beyond the core

Everything above except `useMachine` and `explain` comes from `@local/fsm` (covered in [the Core API](docs/api.md)). Pull in a subpath only when you need it:

| I want to                                                                     | Import from                                  | Guide                                                        |
| ----------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------ |
| Translate XState v5 / v6 patterns to `@local/fsm`                             | `@local/fsm`                                 | [Coming from XState v5 / v6](docs/from-xstate.md)            |
| Understand every core export (`refuse`, `skip`, `stay`, `to`, pure stepping)  | `@local/fsm`                                 | [Core API](docs/api.md)                                      |
| Handle task outcomes, cancellation, `onError`, and restart keys               | `@local/fsm`                                 | [Tasks, results, and cancellation](docs/work.md)             |
| Set timeouts, absolute deadlines, debounce edits, or queue auto-saves         | `@local/fsm`, `@local/fsm/activities`        | [Timers and auto-save](docs/timing.md)                       |
| Subscribe to streams (`watch`), run dynamic `batch`es, or release `resource`s | `@local/fsm/activities`                      | [Specialized work](docs/activities.md)                       |
| Write one generic machine for any data type                                   | `@local/fsm`                                 | [Generic machines](docs/api.md#reuse-a-machine-for-any-type) |
| Follow multi-state flows (`waitFor`), skip states (`when`), or `emit` outputs | `@local/fsm/workflow`                        | [Workflows and observers](docs/workflows.md)                 |
| Share events/work (`group`, `nest`, `history`), run `child`ren or `parallel`  | `@local/fsm/compose`                         | [Composition](docs/composition.md)                           |
| Use React, Vue, Svelte, or Solid hooks and share actors across components     | `@local/fsm/react`, `vue`, `svelte`, `solid` | [UI frameworks](docs/frameworks.md)                          |
| Validate untrusted input (`f.schema`) or persist snapshots and child trees    | `@local/fsm`, `@local/fsm/persist`           | [Schemas and persistence](docs/persistence.md)               |
| Ask why a screen is stuck or turn a bug report into a replayable test         | `@local/fsm/inspect`                         | [Ask a machine or an actor](docs/inspection.md)              |
| Inspect live diagrams, try events on a copy, and edit TypeScript visually     | `@local/fsm/visual`                          | [See, try and edit a machine](docs/visual.md)                |
| Reproduce race conditions, explore schedules, or check reachability           | `@local/fsm/verify`                          | [Testing and verification](docs/testing.md)                  |

Working on the library itself: [development commands](docs/development.md), [design and bundle costs](docs/design.md), [corpus lessons](docs/corpus.md).
