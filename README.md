<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img alt="" src="docs/images/logo.svg" width="88">
  </picture>
  <br>
  fsm
</h1>

`@understudy-build/fsm` is a TypeScript state machine library inspired by [XState](https://github.com/statelyai/xstate).

- [Type inference](docs/reference/types.md) derives state data, event payloads, task results and refusal reasons from your machine and its services. Once you [narrow the state](docs/api.md#narrow-a-live-view), TypeScript only lets you send events that state handles.
- [Resources](docs/activities.md#borrow-what-the-app-owns) let a machine act on a socket or player while its owner manages availability.
- [Composition](docs/composition.md) lets you share work across states and run independent machines together.
- [Verification](docs/testing.md) helps you find async races and replay the sequence of events that violated an invariant.
- [Standard Schema integration](docs/persistence.md#validate-state-fields) lets you validate untrusted data before it enters a state.
- [Pattern matching](docs/reference/matching.md) lets TypeScript flag missing cases when you handle states, send statuses and task outcomes.
- [Framework adapters](docs/frameworks.md) connect your machine to React, Vue, Svelte and Solid.
- [Bundle size](docs/design.md#bundle-costs) starts at 1.3 kB gzipped for pure transitions and 3.4 kB with an actor.

[Guides](docs/README.md) · [Examples](docs/examples.md) · [Reference](docs/README.md#reference) · [For coding agents](docs/agents.md)

## Install

```sh
pnpm add @understudy-build/fsm
```

## Quick start

```ts
import * as f from "@understudy-build/fsm"

const toggle = f.machine("off", {
  off: { toggle: "on" },
  on: { toggle: "off" },
})

const light = f.actor(toggle)
console.log(light.view.state) // off

light.view.send.toggle()
console.log(light.view.state) // on

light.view.send.toggle()
console.log(light.view.state) // off
light.stop()
```

An actor starts immediately by default. For a [pure transition](docs/api.md#test-transitions-without-an-actor), use `toggle.next.toggle().state`.

## Imports

Use `import * as f from "@understudy-build/fsm"` for [all core operations and types](docs/design.md#what-the-core-exports). Bundlers can drop unused exports when you access helpers directly, as in `f.machine` or `f.watch`.

Import [framework hooks](docs/frameworks.md) from `@understudy-build/fsm/react`, `/vue`, `/solid` or `/svelte`. The [visual editor](docs/visual.md) lives at `@understudy-build/fsm/visual`.

## Async tasks and cancellation

A user searches for Paris, then Lyon. A late reply from Paris must never replace the Lyon result. A cancel button captured during the Paris search must never cancel Lyon either.

```ts
import * as f from "@understudy-build/fsm"

const places = new Map([
  ["Paris", "Eiffel Tower"],
  ["Lyon", "Fourvière"],
])

async function lookup(city: string) {
  return { place: places.get(city) ?? "No match" }
}

const search = f.machine("idle", {
  // TypeScript infers a string for the search event and loading state from lookup's parameter.
  idle: { search: "loading" },
  loading: {
    search: f.to("loading"),
    cancel: "idle",
    lookup: f.run(lookup, { done: "ready", fail: "failed" }),
    timeout: f.after(10_000, "failed"),
  },
  // In ready, TypeScript infers { place: string } from lookup's resolved value.
  ready: { search: "loading", clear: "idle" },
  failed: { search: "loading" }, // A failure or timeout carries no state data here.
})

const app = f.actor(search)

const paris = app.view.send.search("Paris")
console.log(paris.status) // accepted
console.log(app.get()) // { state: "loading", data: "Paris" }
const cancelParis = app.view.send.cancel

const lyon = app.view.send.search("Lyon")
console.log(cancelParis?.().status) // stale
console.log((await paris.tasks.lookup).status) // cancelled
console.log((await lyon.tasks.lookup).status) // done

const { view } = app
if (view.is("ready")) {
  console.log(view.data.place) // Fourvière
  view.send.clear()
}
app.stop()
```

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> loading: search
  loading --> loading: search again
  loading --> idle: cancel
  loading --> ready: lookup done
  loading --> failed: lookup failed or timed out
  ready --> loading: search
  ready --> idle: clear
  failed --> loading: search
```

## How it works

The **machine** defines which events each state accepts. The **actor** holds the current state and runs its tasks and timers.

Each entry starts a **visit**. Both searches enter `loading`, but `f.to("loading")` starts a fresh visit for Lyon. The actor aborts the previous lookup’s `AbortSignal` and drops late replies even if the service ignores the signal.

A **view** captures data and actions for one visit. [Checking the state](docs/api.md#narrow-a-live-view) narrows both. To read the place only when the lookup succeeds, use [`f.select(app.view, "ready")?.data.place`](docs/api.md#select-a-view). A callback captured during the Paris visit returns `stale`. Read `app.view` again for Lyon’s actions. Use [`f.stay`](docs/api.md#re-enter-or-stay) to update data within a visit.

A send returns a **step** immediately. `paris.status` tells you the actor accepted the search. `paris.tasks.lookup` tells you how its task ended. [Choose what to await](docs/work.md#choose-what-to-await) when a send starts several tasks or a workflow spans states.

## Where to go next

- [Build a form](docs/frameworks.md#build-a-form), [queue edits during auto-save](docs/timing.md#auto-save-while-the-user-keeps-typing) or [restore a saved draft](docs/persistence.md#persist-to-localstorage-or-indexeddb).
- [Reproduce the search race](docs/testing.md#reproduce-a-race), [explain a stale click](docs/inspection.md#follow-one-send) or [open the visual inspector](docs/visual.md).
- [Translate an XState machine](docs/from-xstate.md) or [browse all guides and imports](docs/README.md).

## License

[MIT](LICENSE.md)
