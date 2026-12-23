# @local/fsm

`@local/fsm` runs the async work of a screen in a TypeScript state machine. A late reply or a stale click cannot change a newer screen.

## Install

This package is private. From the repository root, use Node 24 and pnpm 12.

```sh
pnpm install --frozen-lockfile
pnpm run build
```

For a separate app, [install the local archive](docs/development.md#install-in-another-app).

## Run a search

A machine is a table. Each key is a state. Inside a state, each key is an event it takes or a task it runs. Save this as `search.mts` in the repository root and run `node search.mts`. It works offline.

```ts
import * as f from "@local/fsm"

const search = f.machine("idle", {
  idle: { search: "loading" }, // move to loading, which stores the data of the event
  loading: f.state<{ city: string }>()({
    search: f.to("loading"), // enter loading again
    cancel: "idle",
    // Runs on entry, and again when city changes.
    lookup: f.task({ input: "city", done: "ready", fail: "failed" }),
    timeout: f.after(10_000, "failed"),
  }),
  ready: f.state<{ place: string; saved?: boolean }>()({
    search: "loading",
    // Stay in ready, and store what the function returns. f.stay() stores the data of the event.
    save: f.stay(({ place }) => ({ place, saved: true })),
  }),
  failed: { search: "loading" },
})

const places = new Map([
  ["Paris", "Eiffel Tower"],
  ["Lyon", "Fourvière"],
])
const app = f.actor(search, {
  tasks: {
    async lookup(city) {
      return { place: places.get(city) ?? "No match" }
    },
  },
})

const paris = app.view.send.search({ city: "Paris" })
console.log(paris.status) // accepted
console.log(app.get()) // { state: "loading", data: { city: "Paris" } }

// Entering loading again cancels the lookup for Paris. Its reply is dropped.
const lyon = app.view.send.search({ city: "Lyon" })
console.log(await paris.tasks.lookup) // { status: "cancelled" }
console.log(await lyon.tasks.lookup) // { status: "done", value: { place: "Fourvière" } }

// Only ready has save, so check the state first. A bare app.view.send.save() does not compile.
const { view } = app
if (view.state === "ready") view.send.save()
console.log(app.get()) // { state: "ready", data: { place: "Fourvière", saved: true } }

// Without a check, call it with ?.() instead. It does nothing here, because ready has no cancel.
app.view.send.cancel?.()
app.stop()
```

In React, `const view = useMachine(search, { tasks })` replaces `f.actor`, and the component renders `view`.

Four rules cover what a machine does:

1. A state takes only the events it lists. On a view that could be in several states, `send.cancel` is possibly `undefined`, because `ready` has no `cancel`. Check first with `if (view.state === "loading")`, or call `view.send.cancel?.()`. To show a button only when it works, write `{view.send.cancel && <button>Cancel</button>}`.
2. A task or a timer starts when its state is entered. It stops when the state is left or entered again.
3. A task starts over when its `input` changes. Other changes to the data leave it running.
4. A view belongs to the state it was read in. After that state is left or entered again, the `send` of the old view returns `{ status: "stale" }` and [changes nothing](docs/api.md#reject-stale-clicks). Read `app.view` for each send. A component gets a new view on each render.

How to write the table:

- `f.state<T>()` declares the data of a state. The second call takes its events and tasks: `f.state<T>()({ ... })`. A state without any is `f.state<T>()` alone. It checks types only, so [validate external input with a schema](docs/persistence.md#validate-state-fields).
- A service returns what the state after `done` stores: here `{ place: string }`. When `done` has a mapper, name the result yourself: `f.task<Place>()({ ... })`.
- The promises in `tasks` never reject. A service that throws takes the `fail` route, and its promise resolves with `{ status: "failed", error }`. Pass [`onError`](docs/work.md#log-failures) to log every failure in one place.

## Build a form in React

An event changes the state in one of three ways. This form needs all three.

| Write                    | What happens                                                                                                                                             | In the form                                    |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `"saved"`                | Move to `saved`, which stores the data of the event if it declares any                                                                                   | A save that succeeded                          |
| `f.to("saving", mapper)` | Move to `saving` with the data that `mapper` returns                                                                                                     | `submit`, and a save that failed               |
| `f.stay(mapper)`         | Stay, with the data that `mapper` returns. Running work continues, except a task whose `input` changed. `f.stay()` stores the data of the event as it is | `edit`, and `submit` when the title is missing |

To start the current state over, write `f.to` with its own name, as the search does. The bare name does not compile there, because [it could mean either](docs/api.md#re-enter-or-stay).

```tsx
// post-form.tsx
import * as f from "@local/fsm"
import { useMachine } from "@local/fsm/react"

export const post = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: f.state<{ title: string; error?: string }>()({
      edit: f.stay(),
      submit: [
        f.to("saving", ({ title }) => title || f.skip),
        f.stay(({ title }) => ({ title, error: "Add a title" })),
      ],
    }),
    saving: f.state<string>()({
      save: f.task({
        done: "saved",
        fail: f.to("draft", (title) => ({ title, error: "The post was not saved" })),
      }),
    }),
    saved: {},
  },
)

type Props = { save: f.TaskOf<typeof post, "save">; onSaved: () => void }

export function PostForm({ save, onSaved }: Props) {
  const view = useMachine(post, { tasks: { save } })
  if (view.state !== "draft") return <output>{view.state}</output>

  const { data, send } = view
  async function submit() {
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

`useMachine` runs the machine for as long as the component is mounted and returns the current view. Render from its `state` and `data` like any other union.

A list of branches runs in order: `f.skip` moves on to the next one. `f.stay()` without a mapper takes the type of `edit` from `draft`.

Keep what the screen shows in the machine. The error is part of `draft`, so an edit clears it, and a failed save returns to the draft with the title intact. Await a task for work outside the screen, such as calling `onSaved`.

When each state renders something different, `view.match` is an optional alternative to a chain of conditions. TypeScript then reports any state you forget, including one you add to the machine later.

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

To keep work running after the component unmounts, [create a shared actor and subscribe with `useActor`](docs/frameworks.md#share-an-actor-across-screens). Vue, Svelte and Solid have [the same two hooks](docs/frameworks.md).

## Ask a machine what it does

`explain` describes a machine without running it. Use it to check a table you wrote, or to read one you did not.

```ts
import * as f from "@local/fsm"
import { explain } from "@local/fsm/inspect"

const translator = f.machine("empty", {
  empty: { write: "translating" },
  translating: f.state<{ text: string; formal: boolean }>()({
    write: f.stay(),
    clear: "empty",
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

It also answers for a running screen: `explain(view)` says what it waits for, and `explain(view.send.clear())` says [why a click did nothing](docs/inspection.md).

To see your machines as diagrams over the running app, try events on a copy and edit the source from there, [add one line to its entry file](docs/visual.md).

## Await only what you need

A send that starts several tasks has one promise for each. Suppose `load` starts `profile`, `permissions` and `audit`:

| What the caller needs               | Code                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Whether the event was accepted      | `send.load(account).status`, which is `accepted`, `refused` or `stale`                                        |
| The profile as soon as it arrives   | `await send.load(account).tasks.profile`                                                                      |
| Two tasks while the third continues | `const { profile, permissions } = send.load(account).tasks`, then `await Promise.all([profile, permissions])` |
| Every outcome, keyed by task name   | `await send.load(account).settled`                                                                            |

[Run the parallel example](docs/work.md#await-a-subset-of-tasks) or [wait for a workflow to reach a specific state](docs/workflows.md#follow-a-payment-through-confirmation).

## Beyond the core

Apart from `useMachine` and `explain`, everything above comes from `@local/fsm`. [The core API](docs/api.md) covers its 12 exports. Import any other helper from a subpath when you meet the problem it solves.

| I want to                                                                     | Import from                                  | Start here                                                   |
| ----------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------ |
| Await one task, a subset, or all tasks from one send                          | `@local/fsm`                                 | [Task results and cancellation](docs/work.md)                |
| Set a timeout, debounce edits, or queue saves                                 | `@local/fsm`, `@local/fsm/activities`        | [Timers and auto-save](docs/timing.md)                       |
| Subscribe to a stream, run a batch, or release a resource                     | `@local/fsm/activities`                      | [Specialized work](docs/activities.md)                       |
| Write one machine that serves any type of data                                | `@local/fsm`                                 | [Generic machines](docs/api.md#reuse-a-machine-for-any-type) |
| Follow a payment to its end, skip a state, or report an event                 | `@local/fsm/workflow`                        | [Workflows and observers](docs/workflows.md)                 |
| Share events and work across states, run child machines or parallel regions   | `@local/fsm/compose`                         | [Composition](docs/composition.md)                           |
| Share an actor or subscribe to one field in React, Vue, Svelte, or Solid      | `@local/fsm/react`, `vue`, `svelte`, `solid` | [UI frameworks](docs/frameworks.md)                          |
| Validate inputs or persist snapshots                                          | `@local/fsm`, `@local/fsm/persist`           | [Schemas and persistence](docs/persistence.md)               |
| Read what a machine does, or why a screen is stuck                            | `@local/fsm/inspect`                         | [Ask a machine or an actor](docs/inspection.md)              |
| See a running machine as a diagram, try events on a copy, and edit its source | `@local/fsm/visual`                          | [See, try and edit a machine](docs/visual.md)                |
| Reproduce races or check reachability                                         | `@local/fsm/verify`                          | [Testing and verification](docs/testing.md)                  |

Working on the library: [development commands](docs/development.md), [design and bundle costs](docs/design.md), [corpus lessons](docs/corpus.md).
