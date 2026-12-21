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
    search: "loading",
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
const app = f
  .actor(search, {
    tasks: {
      async lookup(city) {
        return { place: places.get(city) ?? "No match" }
      },
    },
  })
  .start()

try {
  const send = app.at("idle")!
  const { lookup } = await send.search({ city: "Paris" })
  if (lookup._tag === "done") console.log(lookup.value.place) // Eiffel Tower
  console.log(app.get()) // { place: "Eiffel Tower", _tag: "ready" }
} finally {
  app.stop()
}
```

The transition to `loading` happens immediately. Its `lookup` task makes `send.search` awaitable, and the results are keyed by task name. TypeScript infers the service input from `city` and the result from `ready`. A rejected lookup takes the `fail` route and resolves `lookup` with `{ _tag: "failed", error }`.

Each entry into a state starts a **visit**. [Search again before Paris finishes](docs/work.md#read-a-task-outcome) and the first `lookup` resolves with `{ _tag: "cancelled" }`. The actor ignores late replies.

Use `f.state<T>()` for trusted data. For external input, [validate fields with a schema](docs/persistence.md#validate-state-fields).

## Await only what you need

Call the action once. Each task the state starts has its own promise.

| What the caller needs               | Code                                                                                                           |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| The profile as soon as it arrives   | `const profile = await send.load({ user, team }).profile`                                                      |
| Two tasks while others keep running | `const { profile, permissions } = send.load({ user, team })`, then `await Promise.all([profile, permissions])` |
| Every outcome, keyed by task name   | `const results = await send.load({ user, team })`                                                              |

[Run the parallel example](docs/work.md#await-a-subset-of-tasks) or [wait for a workflow to reach a specific state](docs/workflows.md#follow-a-payment-through-confirmation).

## Connect a UI

In React, render from machine state. Await a send when the caller has something else to do, such as opening the uploaded file.

```tsx
import * as f from "@local/fsm"
import { useMachine } from "@local/fsm/react"

const upload = f.machine("idle", {
  idle: { start: "uploading" },
  uploading: f.state<{ file: string }>()({
    cancel: "idle",
    transfer: f.task({ input: "file", done: "success", fail: "failed" }),
  }),
  failed: { reset: "idle" },
  success: f.state<{ url: string }>()({}),
})

type Props = {
  file: string
  transfer: f.TaskOf<typeof upload, "transfer">
  onUploaded: (url: string) => void
}

export function Upload({ file, transfer, onUploaded }: Props) {
  const view = useMachine(upload, { key: file, tasks: { transfer } })
  return view.match({
    idle: ({ send }) => {
      async function submit() {
        const result = await send.start({ file }).transfer
        if (result._tag === "done") onUploaded(result.value.url)
      }
      return <button onClick={submit}>Upload</button>
    },
    uploading: ({ state, send }) => <button onClick={() => send.cancel()}>Cancel {state.file}</button>,
    failed: ({ send }) => <button onClick={() => send.reset()}>Upload failed. Reset</button>,
    success: ({ state }) => <a href={state.url}>Open file</a>,
  })
}
```

`useMachine` stops the upload on unmount or a change of `key`. To keep work running across screens, [start a shared actor and subscribe with `useActor`](docs/frameworks.md#share-an-actor-across-screens).

## Guides

| I want to                                                                  | Start here                                     |
| -------------------------------------------------------------------------- | ---------------------------------------------- |
| Await one task, a subset, or all tasks from one send                       | [Task results and cancellation](docs/work.md)  |
| Follow a payment through confirmation or observe a state reached elsewhere | [Workflows and observers](docs/workflows.md)   |
| Choose fields, refuse actions, or run pure transitions                     | [Core API](docs/api.md)                        |
| Share an actor or subscribe to one field in React, Vue, Svelte, or Solid   | [UI frameworks](docs/frameworks.md)            |
| Debounce edits, queue saves, or set a deadline                             | [Timers and auto-save](docs/timing.md)         |
| Run a batch, release a resource, or subscribe to a stream                  | [Specialized work](docs/activities.md)         |
| Share work across states or coordinate children                            | [Composition](docs/composition.md)             |
| Validate inputs or persist snapshots                                       | [Schemas and persistence](docs/persistence.md) |
| Reproduce races or check reachability                                      | [Testing and verification](docs/testing.md)    |

See [design and bundle costs](docs/design.md#bundle-costs), [corpus lessons](docs/corpus.md), and [development commands](docs/development.md).
