# @local/fsm

`@local/fsm` runs async work in TypeScript state machines and prevents late replies or stale clicks from changing a newer screen.

## Install

This package is private. From the repository root, use Node 24 and pnpm 12.

```sh
pnpm install --frozen-lockfile
pnpm run build
```

For a separate app, [install the local archive](docs/development.md#install-in-another-app).

## Run a search

Save this as `search.mts` in the repository root and run `node search.mts`. It works offline.

```ts
import * as f from "@local/fsm"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<{ city: string }>()({
    search: f.to("loading"),
    cancel: "idle",
    lookup: f.task({ input: "city", done: "ready", fail: "failed" }),
  }),
  ready: f.state<{ place: string }>()({ search: "loading" }),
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

const step = app.view.send.search({ city: "Paris" })
console.log(step.status) // accepted
const lookup = await step.tasks.lookup
if (lookup.status === "done") console.log(lookup.value.place) // Eiffel Tower
console.log(app.get()) // { state: "ready", data: { place: "Eiffel Tower" } }
app.stop()
```

The actor runs from the moment you create it until `stop()`. A send changes the state before it returns. The promises in `tasks` never reject: a service that throws takes the `fail` route and resolves its promise with `{ status: "failed", error }`. Pass [`onError`](docs/work.md#log-failures) to the actor to log every failure in one place.

TypeScript checks the service against the machine: `lookup` receives the `city` field and must return the data of `ready`.

Each entry into a state starts a **visit**. Its sends and the work the state declares end with it. [Search again before Paris finishes](docs/work.md#read-a-task-outcome) and the first `lookup` resolves with `{ status: "cancelled" }`, even if its service replies later.

`f.state<T>()` trusts its caller. For external input, [validate fields with a schema](docs/persistence.md#validate-state-fields).

## Await only what you need

A send that starts several tasks has one promise for each. Suppose `load` starts `profile`, `permissions` and `audit`:

| What the caller needs               | Code                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Whether the event was accepted      | `send.load(account).status`                                                                                   |
| The profile as soon as it arrives   | `await send.load(account).tasks.profile`                                                                      |
| Two tasks while the third continues | `const { profile, permissions } = send.load(account).tasks`, then `await Promise.all([profile, permissions])` |
| Every outcome, keyed by task name   | `await send.load(account).settled`                                                                            |

[Run the parallel example](docs/work.md#await-a-subset-of-tasks) or [wait for a workflow to reach a specific state](docs/workflows.md#follow-a-payment-through-confirmation).

## In React

`useMachine` runs the machine for as long as the component is mounted and returns the current view. Render from its `state` and `data` like any other union.

```tsx
// post-form.tsx
import * as f from "@local/fsm"
import { useMachine } from "@local/fsm/react"

export const post = f.machine(
  "draft",
  { title: "" },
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

`edit` replaces the data of `draft`, so `f.stay()` takes the event's type from that state and [keeps its running tasks and timers](docs/api.md#re-enter-or-stay). `submit` tries its branches in order, and `f.skip` moves on to the next.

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

## Guides

| I want to                                                                  | Start here                                     |
| -------------------------------------------------------------------------- | ---------------------------------------------- |
| Choose data, refuse events, or run pure transitions                        | [Core API](docs/api.md)                        |
| Await one task, a subset, or all tasks from one send                       | [Task results and cancellation](docs/work.md)  |
| Share an actor or subscribe to one field in React, Vue, Svelte, or Solid   | [UI frameworks](docs/frameworks.md)            |
| Set a timeout, debounce edits, or queue saves                              | [Timers and auto-save](docs/timing.md)         |
| Follow a payment through confirmation or observe a state reached elsewhere | [Workflows and observers](docs/workflows.md)   |
| Validate inputs or persist snapshots                                       | [Schemas and persistence](docs/persistence.md) |
| Reproduce races or check reachability                                      | [Testing and verification](docs/testing.md)    |
| Share work across states or coordinate children                            | [Composition](docs/composition.md)             |
| Run a batch, release a resource, or subscribe to a stream                  | [Specialized work](docs/activities.md)         |

Working on the library: [development commands](docs/development.md), [design and bundle costs](docs/design.md), [corpus lessons](docs/corpus.md).
