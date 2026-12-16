# @local/fsm

`@local/fsm` ties actions and async work to a TypeScript state machine so stale clicks and late responses cannot change the next screen.

## Install

This package is private. To run the examples in the repository, use Node 24 and pnpm 12 from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm run build
```

For a separate app, [install the local archive](#install-in-another-app). The core has no runtime dependencies.

## Run a search

Save this as `search.mts` and run `node search.mts`. The lookup uses local data so you can run it offline.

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
      async lookup(city, { signal }) {
        signal.throwIfAborted()
        return { place: places.get(city) ?? "No match" }
      },
    },
  })
  .start()

try {
  app.at("idle")!.search({ city: "Paris" })
  app.at("loading")!.search({ city: "Lyon" })
  console.log(await f.waitFor(app, "ready")) // { place: "Fourvière", _tag: "ready" }
} finally {
  app.stop()
}
```

Entering `loading` a second time starts a new **visit**. The actor aborts the Paris lookup and ignores any late result. Pass `signal` to `fetch` to cancel the underlying request. You can [reproduce a race](docs/testing.md#reproduce-a-race) without a network or timers.

- `f.machine` defines the transitions. A string such as `"loading"` names the destination, and `_tag` identifies the current state.
- `f.actor` owns the current state and runs work. Call `start()` to keep work running without subscribers. `waitFor` alone never starts work.
- `f.state<T>()` trusts the caller. A direct transition copies extra enumerable fields too. Use [`f.schema(validator)`](docs/persistence.md#validate-state-fields) to validate data or [`f.to`](docs/api.md#choose-what-enters-state) to select fields.

## Reject stale clicks

Capture an action when you render a screen. `at(tag)` returns `undefined` if that state is inactive. A captured action belongs to the visit that created it, even when the next screen has the same tag.

```ts
import * as f from "@local/fsm"

const gallery = f.machine("grid", {
  grid: { open: "preview" },
  preview: f.state<{ file: string }>()({ open: "preview", close: "grid" }),
})

const viewer = f.actor(gallery)
viewer.at("grid")!.open({ file: "pier.jpg" })
const pier = viewer.at("preview")!
pier.open({ file: "beach.jpg" })

console.log(pier.close()) // { _tag: "stale" }
console.log(viewer.get()) // { file: "beach.jpg", _tag: "preview" }
viewer.at("preview")!.close()
console.log(viewer.get()) // { _tag: "grid" }
```

Use `actor.attempt(event)` for a message that should go to whichever state is active at delivery. Use [`f.stay`](docs/api.md#carry-data-refuse-actions-and-emit-outputs) when you want to update fields without ending the current visit or revoking its callbacks.

## Test transitions without an actor

Use `next` for a known path and `step` when you already have the state. Both check event availability at compile time. Use `attempt` when an event might be unavailable. None of these starts tasks or timers.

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

## Connect a UI

In a React app, use `useMachine` when unmounting the component should cancel the upload. Use [`useActor`](docs/frameworks.md#choose-who-owns-the-work) to follow an actor owned elsewhere.

```tsx
import * as f from "@local/fsm"
import { useMachine } from "@local/fsm/react"

const upload = f.machine("idle", {
  idle: { start: "uploading" },
  uploading: f.state<{ file: string }>()({
    cancel: "idle",
    transfer: f.task({ input: "file", done: "success", fail: "failed" }),
  }),
  failed: { retry: "uploading" },
  success: {},
})

type Props = { file: string; transfer: f.TaskOf<typeof upload, "transfer"> }

export function Upload({ file, transfer }: Props) {
  const view = useMachine(upload, { key: file, tasks: { transfer } })
  return view.match({
    idle: ({ send }) => <button onClick={() => send.start({ file })}>Upload</button>,
    uploading: ({ state, send }) => <button onClick={() => send.cancel()}>Cancel {state.file}</button>,
    failed: ({ send }) => <button onClick={() => send.retry({ file })}>Retry</button>,
    success: () => <output>Uploaded</output>,
  })
}
```

Changing `key` starts a fresh upload session for the new file. TypeScript checks that `view.match` covers every state and that each branch uses only the actions available there.

## Install in another app

Build the package as described [above](#install), then create the archive in the repository root.

```sh
pnpm pack --pack-destination artifacts
```

From an app next to the `fsm-prototype` checkout, install the archive.

```sh
pnpm add ../fsm-prototype/artifacts/local-fsm-0.1.0.tgz
```

Use strict TypeScript with ES2022 and DOM or Node types for `AbortSignal`. Install the framework or validator used by your app separately.

## Bundle size

The minified, gzipped browser bundle is **1,510 bytes** for `machine`, **2,683 bytes** with `actor`, and **4,447 bytes** with both `actor` and `task`. The `machine` and `useMachine` pair is **3,280 bytes** excluding React. See [measurements and methodology](docs/design.md#bundle-costs) for other imports and complete examples.

## Guides

| Task                                                                   | Guide                                          |
| ---------------------------------------------------------------------- | ---------------------------------------------- |
| Choose state fields, handle refusals, or diagnose a missing update     | [Core API](docs/api.md)                        |
| Run requests, timers, auto-save, batches, resources, or streams        | [Background work](docs/work.md)                |
| Connect React, Vue, Svelte, or Solid and choose work ownership         | [UI frameworks](docs/frameworks.md)            |
| Nest states with history, compose child machines, joins, or pure trees | [Composition](docs/composition.md)             |
| Validate inputs with Standard Schema and persist snapshots or trees    | [Schemas and persistence](docs/persistence.md) |
| Verify reachability, interleave callbacks, or simulate schedules       | [Testing and verification](docs/testing.md)    |
| Inspect commit order, bundle costs, and prototype trade-offs           | [Design and bundle costs](docs/design.md)      |
| Review corpus replay lessons and runtime scope boundaries              | [Corpus lessons](docs/corpus.md)               |
| Run checks, benchmarks, offline demos, or copy examples to another app | [Development](docs/development.md)             |
