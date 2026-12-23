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
console.log(await step.tasks.lookup) // { status: "done", value: { place: "Eiffel Tower" } }
console.log(app.get()) // { state: "ready", data: { place: "Eiffel Tower" } }

const paris = app.view.send.search({ city: "Paris" })
const lyon = app.view.send.search({ city: "Lyon" })
console.log(await paris.tasks.lookup) // { status: "cancelled" }
console.log(await lyon.tasks.lookup) // { status: "done", value: { place: "Fourvière" } }
app.stop()
```

- Each key of the machine is a state, and each key of a state is an event it accepts or work it runs.
- `f.state<T>()` declares the data a state holds. Call the result with the events and work of the state, or use it as it is when the state has none. It checks types only, so [validate external input with a schema](docs/persistence.md#validate-state-fields).
- `f.task` runs on entry. TypeScript checks the service against the machine: `lookup` receives the `city` field and must return the data of `ready`.
- `f.actor` runs the machine until `stop()`. A send changes the state before it returns. The promises in `tasks` never reject: a service that throws takes the `fail` route and resolves its promise with `{ status: "failed", error }`. Pass [`onError`](docs/work.md#log-failures) to log every failure in one place.

### A new visit cancels the old work

Each entry into a state starts a **visit**, and leaving the state ends it. The search for Lyon arrives in `loading`, and `f.to("loading")` enters that state again, so the visit for Paris ends: its lookup is cancelled, and the actor drops the reply even if the service sends it later. A click handler captured during an ended visit [does nothing either](docs/api.md#reject-stale-clicks).

## Build a form in React

An event changes the state in one of three ways. This form needs all three.

| Write                        | When                                                                                         | In the form                                    |
| ---------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `"saved"`                    | Move to another state, which stores the data that arrives                                    | A save that succeeded                          |
| `f.to("saving", mapper)`     | Move to a state and compute its data                                                         | `submit`, and a save that failed               |
| `f.stay()`, `f.stay(mapper)` | Change the data of the current state. The visit continues, with its running tasks and timers | `edit`, and `submit` when the title is missing |

To enter the current state again, write `f.to`, as the search does. TypeScript rejects a state that names itself, because [the restart would look like an update](docs/api.md#re-enter-or-stay).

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

## Await only what you need

A send that starts several tasks has one promise for each. Suppose `load` starts `profile`, `permissions` and `audit`:

| What the caller needs               | Code                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Whether the event was accepted      | `send.load(account).status`                                                                                   |
| The profile as soon as it arrives   | `await send.load(account).tasks.profile`                                                                      |
| Two tasks while the third continues | `const { profile, permissions } = send.load(account).tasks`, then `await Promise.all([profile, permissions])` |
| Every outcome, keyed by task name   | `await send.load(account).settled`                                                                            |

[Run the parallel example](docs/work.md#await-a-subset-of-tasks) or [wait for a workflow to reach a specific state](docs/workflows.md#follow-a-payment-through-confirmation).

## Beyond the core

Apart from `useMachine`, everything above comes from `@local/fsm`. [The core API](docs/api.md) covers its 12 exports. Import any other helper from a subpath when you meet the problem it solves.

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
| Find out why a screen is stuck or a click did nothing                         | `@local/fsm/inspect`                         | [Ask an actor why](docs/inspection.md)                       |
| See a running machine as a diagram, try events on a copy, and edit its source | `@local/fsm/visual`                          | [See, try and edit a machine](docs/visual.md)                |
| Reproduce races or check reachability                                         | `@local/fsm/verify`                          | [Testing and verification](docs/testing.md)                  |

Working on the library: [development commands](docs/development.md), [design and bundle costs](docs/design.md), [corpus lessons](docs/corpus.md).
