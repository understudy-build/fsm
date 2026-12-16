# @local/fsm

`@local/fsm` is a TypeScript state machine library that binds UI actions and async work to each state visit, so late clicks and stale responses cannot mutate newer state.

## Install

Build and pack the private ESM package from the repository root with Node 24 and pnpm 12:

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm pack --pack-destination artifacts
```

In a sibling app, install the resulting archive:

```sh
pnpm add ../fsm-prototype/artifacts/local-fsm-0.1.0.tgz
```

Use strict TypeScript with ES2022 and DOM or Node types for `AbortSignal`. The core package has zero runtime dependencies; install a validator or framework peer only if you use it.

## Bundle size

`@local/fsm` ships side-effect-free ESM so unused runners, validators, nested groups, child trees, and tools tree-shake out. Measurements are ES2022 browser bundles in bytes (`esbuild` 0.28.2, minified, gzip level 9, default Brotli, framework peers external).

| Import                              | Minified |     Gzip |   Brotli |
| ----------------------------------- | -------: | -------: | -------: |
| `machine`                           |  3,037 B |  1,522 B |  1,348 B |
| `machine`, `actor`                  |  5,635 B |  2,684 B |  2,424 B |
| `machine`, `actor`, `task`          |  9,968 B |  4,515 B |  4,095 B |
| `machine`, `actor`, `task`, `after` | 11,220 B |  4,996 B |  4,532 B |
| `machine` + React `useMachine`      |  7,138 B |  3,285 B |  2,980 B |
| React `useActor` (observe only)     |  1,144 B |    625 B |    550 B |
| All `@local/fsm` core exports       | 36,225 B | 13,788 B | 12,513 B |

With `machine`, the `useMachine` hooks cost 3,023 B for Solid, 3,028 B for Svelte, 3,065 B for Vue and 3,285 B for React (gzip). The four `useActor` hooks measure 624–680 B. The `@local/fsm/persist` (2,473 B) and `@local/fsm/verify` (6,822 B) subpaths stay out of core bundles. See [bundle costs](docs/design.md#bundle-costs) for every entry point and example app, or run `pnpm run size` to reproduce.

## Run a search

Save as `search.mts` in the repository root (or in a sibling app with `@local/fsm` installed) and run `node search.mts`:

```ts
import * as f from "@local/fsm"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<{ city: string }>().pick(["city"])({
    search: "loading",
    cancel: "idle",
    lookup: f.task({ input: "city", done: "ready", fail: "failed" }),
  }),
  ready: f.state<{ place: string }>().pick(["place"])({ search: "loading" }),
  failed: { search: "loading" },
})

const app = f
  .actor(search, {
    tasks: {
      async lookup(city, { signal }) {
        signal.throwIfAborted()
        return { place: city.toUpperCase() }
      },
    },
  })
  .start()

app.at("idle")?.search({ city: "Paris" })
app.at("loading")?.search({ city: "Lyon" })
console.log(await f.waitFor(app, "ready")) // { place: "LYON", _tag: "ready" }
app.stop()
```

Re-entering `loading` starts a new visit, aborts the Paris lookup, and drops its reply even if the service ignores `signal`. Pass `signal` to cancellable I/O like `fetch`.

- Use `at(tag)` for callbacks bound to the active visit (returns `undefined` when `tag` is inactive) or `f.observe(actor)` for discriminated live views. Use `attempt(event)` for dynamic or wire events targeting whichever state is active at delivery.
- Read `get()` for the current state and `subscribe(listener)` for future commits. Call `start()` when an actor owns async work outside a UI subscription.

## Reject stale clicks

Each transition into a state starts a new visit, even when the tag does not change. Previously captured `at(tag)` callbacks return `{ _tag: "stale" }` once that visit ends:

```ts
import * as f from "@local/fsm"

const gallery = f.machine("grid", {
  grid: { open: "preview" },
  preview: f.state<{ file: string }>().pick(["file"])({ open: "preview", close: "grid" }),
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

Use [`f.stay`](docs/api.md#carry-data-refuse-actions-and-emit-outputs) when you want to update fields without ending the current visit or revoking its callbacks.

## Test transitions without an actor

Step a machine synchronously without starting timers or tasks. `next` chains known paths, `step` checks at compile time that every source state handles the event, and `attempt` returns `{ _tag: "ignored" }` for unavailable events:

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

## Reproduce a race

Use [`simulate`](docs/testing.md#simulate-timing-and-child-trees) to control task replies and virtual time deterministically without mocks or sleeps. Here a late response from an earlier team is dropped after switching teams (`examples/account.ts`):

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

## Connect a UI

Each adapter (`react`, `vue`, `svelte`, `solid`) exports `useMachine` (component-owned actor) and `useActor` (externally owned actor). `view.match` narrows state, fields, actions, and declared children exhaustively:

```tsx
import * as f from "@local/fsm"
import { useMachine } from "@local/fsm/react"

const upload = f.machine("idle", {
  idle: { start: "uploading" },
  uploading: f.state<{ file: string }>().pick(["file"])({
    cancel: "idle",
    send: f.task({ input: "file", done: "success", fail: "failed" }),
  }),
  failed: { retry: "uploading" },
  success: {},
})

export function Upload({ file, send }: { file: string; send: f.TasksOf<typeof upload>["send"] }) {
  const view = useMachine(upload, { tasks: { send } })
  return view.match({
    idle: ({ send }) => <button onClick={() => send.start({ file })}>Upload</button>,
    uploading: ({ state, send }) => <button onClick={() => send.cancel()}>Cancel {state.file}</button>,
    failed: ({ send }) => <button onClick={() => send.retry({ file })}>Retry</button>,
    success: () => <output>Uploaded</output>,
  })
}
```

## Guides

| Task                                                                   | Guide                                          |
| ---------------------------------------------------------------------- | ---------------------------------------------- |
| Define data rows, refusals, outputs, views, types, or debug updates    | [Core API](docs/api.md)                        |
| Run requests, timers, auto-save, batches, resources, or streams        | [Background work](docs/work.md)                |
| Connect React, Vue, Svelte, or Solid and choose work ownership         | [UI frameworks](docs/frameworks.md)            |
| Nest states with history, compose child machines, joins, or pure trees | [Composition](docs/composition.md)             |
| Validate inputs with Standard Schema and persist snapshots or trees    | [Schemas and persistence](docs/persistence.md) |
| Verify reachability, interleave callbacks, or simulate schedules       | [Testing and verification](docs/testing.md)    |
| Inspect commit order, bundle costs, and prototype trade-offs           | [Design and bundle costs](docs/design.md)      |
| Review corpus replay lessons and runtime scope boundaries              | [Corpus lessons](docs/corpus.md)               |
| Run checks, benchmarks, offline demos, or copy examples to another app | [Development](docs/development.md)             |
