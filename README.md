<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img alt="" src="docs/images/logo.svg" width="88">
  </picture>
  <br>
  fsm
</h1>

`@understudy-build/fsm` is a TypeScript state machine library inspired by [XState](https://github.com/statelyai/xstate).

- [Small](#bundle-size): 1.3 kB gzipped for pure transitions, 3.1 kB with an actor.
- [Composable](docs/composition.md): each state owns its data, actions and work. Group states to share work or run independent machines together.
- [Verifiable](docs/testing.md): reproduce async races on a virtual clock, check invariants and replay a failing sequence of events.
- [Type inference](docs/reference/types.md): infer state data, event payloads, task results and refusal reasons. The current state narrows `view.send` to the actions you can take.
- [Standard Schema integration](docs/persistence.md#validate-state-fields): parse untrusted data on entry with a synchronous validator such as Zod or Valibot.
- [Pattern matching](docs/reference/matching.md): handle every state, send status or task outcome with `.match(...)`.
- [Frameworks](docs/frameworks.md): `useMachine` and `useActor` support React, Vue, Svelte and Solid.

[Guides](docs/README.md) · [Examples](docs/examples.md) · [Reference](docs/README.md#reference) · [For coding agents](docs/agents.md)

## Install

```sh
pnpm add @understudy-build/fsm
```

Use TypeScript 5.9 or later with `"strict": true`. The examples use ES modules, an ES2022 target and DOM or Node types for `AbortSignal`. On Node, use 24.11 or later. Install your framework and validator separately if you use them.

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

An actor starts immediately by default. To try the same transition without starting an actor, read [`toggle.next.toggle().state`](docs/api.md#test-transitions-without-an-actor).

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

A **view** captures state, data and the actions for that visit. The old cancel button returns `stale`. Read `app.view` again for Lyon’s actions. Use [`f.stay`](docs/api.md#re-enter-or-stay) to update data within a visit.

A send returns a **step** immediately. `paris.status` tells you the actor accepted the search. `paris.tasks.lookup` tells you how its task ended. [Choose what to await](docs/work.md#choose-what-to-await) when a send starts several tasks or a workflow spans states.

## Where to go next

- [Build a form](docs/frameworks.md#build-a-form-in-react), [queue edits during auto-save](docs/timing.md#auto-save-while-the-user-keeps-typing) or [restore a saved draft](docs/persistence.md#persist-to-localstorage-or-indexeddb).
- [Reproduce the search race](docs/testing.md#reproduce-a-race), [explain a stale click](docs/inspection.md#follow-one-send) or [open the visual inspector](docs/visual.md).
- [Translate an XState machine](docs/from-xstate.md) or [browse all guides and imports](docs/README.md).

## Bundle size

A pure machine takes 1.3 kB gzipped. Adding a synchronous actor brings that to 3.1 kB. A machine with an actor, a task and a timer takes 5.6 kB. [See the measured bundles](docs/design.md#bundle-costs) for framework adapters, composition and developer tools.

## License

[MIT](LICENSE.md)
