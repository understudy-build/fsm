<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img alt="" src="docs/images/logo.svg" width="88">
  </picture>
  <br>
  fsm
</h1>

`@understudy-build/fsm` is a TypeScript state machine that keeps late replies from overwriting the current screen.

## Install

```sh
pnpm add @understudy-build/fsm
```

To build from a checkout or test a local archive, see [development and checks](docs/development.md#install-in-another-app).

## Run a search

Save this offline example as `search.mts` in the repository root and run `node search.mts`. Start two searches in a row to see which reply reaches the screen.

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

// Each search starts lookup, so TypeScript knows the step has tasks.lookup.
const paris = app.view.send.search("Paris")
console.log(paris.status) // accepted
console.log(app.get()) // { state: "loading", data: "Paris" }

const lyon = app.view.send.search("Lyon")
console.log(await paris.tasks.lookup) // { status: "cancelled" }
console.log(await lyon.tasks.lookup) // { status: "done", value: { place: "Fourvière" } }

const { view } = app
if (view.state === "ready") {
  // In ready, place is a string and clear() takes no argument.
  console.log(view.data.place) // Fourvière
  view.send.clear()
}
console.log(app.get()) // { state: "idle" }

app.stop()
```

Each call to `search` starts a new visit to `loading`. The actor cancels the previous lookup and aborts its signal. Even if it ignores the signal, its reply cannot replace the newer result.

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

- To call `search({ city: "Paris" })`, add [`input: "city"`](docs/work.md#infer-state-data-from-a-service) to `f.run`. The state keeps the object and the service receives the string.
- To store just the place name, use `done: f.to("ready", (_, result) => result.place)`. When both functions are inline, [use `done: { to, map }`](docs/work.md#map-a-service-result) to infer the result.
- To keep `ready` empty, wrap its handlers in `f.on(f.discard, { ... })`. The caller still receives the result through `step.tasks.lookup`.
- To override the lookup for one actor, pass `{ tasks: { lookup: otherLookup } }` to `f.actor`. Use [`f.task`](docs/work.md#read-a-task-outcome) when every caller must supply it.
- Read `app.view` again after a transition. A click from a previous visit [returns `{ status: "stale" }`](docs/api.md#reject-stale-clicks). Use `app.view.send.cancel?.()` when the current state might have no `cancel` event.

## Build a form in React

`useMachine` starts an actor on mount and stops it on unmount. Try submitting a title made of spaces. The schema rejects it before `save` starts, so the form can show the error and keep the draft.

```tsx
// post-form.tsx
import * as f from "@understudy-build/fsm"
import { useMachine } from "@understudy-build/fsm/react"
import type { SyntheticEvent } from "react"
import { z } from "zod"

const validTitle = z.string().trim().min(1, "Add a title")

export const post = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: f.on(f.data<{ title: string; error?: string }>, {
      // TypeScript infers { title: string; error?: string } for edit from draft.
      edit: f.stay(),
      submit: f.to("saving", ({ title }) => title),
    }),
    saving: f.on(f.schema(validTitle), {
      // TypeScript infers a string input from saving and a void result from saved.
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
  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault()
    const result = await send.submit().tasks.save
    result.match({
      done: () => onSaved(),
      refused: ({ reason }) => {
        // TypeScript infers f.Invalid<"saving"> from the destination schema.
        send.edit({ title: data.title, error: reason.issues[0]?.message ?? "Invalid title" })
      },
      // The machine handles failed saves. The other outcomes need no UI update.
      // TypeScript narrows the remaining statuses to "failed" | "cancelled" | "stale" | "stopped".
      otherwise: () => {},
    })
  }
  return (
    <form onSubmit={(event) => void submit(event)}>
      <input
        aria-label="Title"
        value={data.title}
        onChange={(event) => send.edit({ title: event.currentTarget.value })}
      />
      <button type="submit">Save</button>
      <output>{data.error}</output>
    </form>
  )
}
```

A refusal keeps the draft active and resolves the save promise with the same reason. Matching the task outcome handles both an immediate refusal and one that arrives after a [queued send](docs/api.md#diagnose-a-missing-update). The next edit clears the error. For several fields, use [`reason.issues`](#validate-state-with-standard-schema) to find each field's path.

Once validation succeeds, `save` receives the trimmed title. A rejected save takes the `fail` route back to `draft`.

Use `view.match` to render by state. Omit `otherwise` when you want TypeScript to flag a missing handler each time you add a state. Include it to handle [all remaining states](docs/api.md#narrow-a-live-view) together.

```tsx
import type * as f from "@understudy-build/fsm"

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

Inferred types and explicit `f.data<T>` declarations only check code at compile time. Use `f.schema(validator)` to parse untrusted data on entry. Any synchronous [Standard Schema v1](https://standardschema.dev/schema) validator works.

```ts
import * as f from "@understudy-build/fsm"
import { z } from "zod"

const form = f.machine("empty", {
  empty: { submit: "ready" }, // Inferred input is { price: string }.
  // TypeScript infers { price: number } for ready from the schema output.
  ready: f.on(f.schema(z.strictObject({ price: z.string().regex(/^\d+$/).transform(Number) })), {
    reset: "empty",
  }),
})

const app = f.actor(form)
app.view.send.submit?.({ price: "25" })
console.log(app.get()) // { state: "ready", data: { price: 25 } }

app.view.send.reset?.()
const step = app.view.send.submit?.({ price: "free" })
const message = step?.match({
  // TypeScript infers a number for data.price and f.Invalid<"ready"> for reason.
  accepted: ({ data }) => `Price: ${data.price}`,
  refused: ({ reason }) => `Check ${reason.issues[0]?.path?.join(".") ?? "the form"}`,
  otherwise: ({ status }) => status, // Inferred as "queued" | "stale".
})
console.log(message) // Check price
console.log(app.get()) // { state: "empty" }
app.stop()
```

On `f.stay`, unchanged plain objects keep their references so keyed tasks can keep running. When a schema changes the type, [provide an encoder](docs/persistence.md#migrate-versions-and-encode-non-json-values) to save the parsed value and restore it later.

## Ask a machine what it does

`explain` prints a plain-English summary of any machine without running it, or diagnoses why a running screen ignored a click:

```ts
import * as f from "@understudy-build/fsm"
import { explain } from "@understudy-build/fsm/inspect"

const translator = f.machine("empty", {
  empty: { write: "translating" },
  translating: f.on(f.data<{ text: string; formal: boolean }>, {
    write: f.stay(),
    clear: "empty",
    // TypeScript infers a string input from text and a string result from shown.
    translate: f.task({ input: "text", done: "shown", fail: "empty" }),
  }),
  shown: f.on(f.data<string>, { write: "translating" }),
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
    done     → shown, stores the task result
    fail     → empty

shown
  write  → translating, stores the data of the event, starts translate

A state takes no event that it does not list.
Leaving a state, or entering it again, stops its work. Late replies and clicks from before do nothing.
```

Changing only `formal` keeps the translation running because `text` is its restart key.

In development, pass a live view (`explain(view)`) to see what it is waiting for, or wrap a send (`explain(view.send.clear())`) to see [why a click did nothing](docs/inspection.md). To view live diagrams over your running app, simulate events on a copy, and edit the TypeScript source from the diagram, [add one line to your entry file](docs/visual.md).

## Await only what you need

When one send starts several tasks, TypeScript infers a separate promise for each task name.

| What the caller needs                  | Code                                                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| The immediate outcome                  | [`send.load(account).status`](docs/api.md#diagnose-a-missing-update)                                   |
| One task as soon as it finishes        | `await send.load(account).tasks.profile`                                                               |
| Two tasks while a third keeps running  | `const { profile, permissions } = send.load(account).tasks; await Promise.all([profile, permissions])` |
| Every task outcome, keyed by task name | `await send.load(account).settled`                                                                     |

See [awaiting parallel tasks](docs/work.md#await-a-subset-of-tasks) or [waiting across multiple states](docs/workflows.md#follow-a-payment-through-confirmation).

## Beyond the core

Everything above except `useMachine` and `explain` comes from `@understudy-build/fsm` (covered in [the Core API](docs/api.md)). Pull in a subpath only when you need it:

| I want to                                                                     | Import from                                                 | Guide                                                        |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------ |
| Translate XState v5 / v6 patterns to `@understudy-build/fsm`                  | `@understudy-build/fsm`                                     | [Coming from XState v5 / v6](docs/from-xstate.md)            |
| Understand every core export (`refuse`, `skip`, `stay`, `to`, pure stepping)  | `@understudy-build/fsm`                                     | [Core API](docs/api.md)                                      |
| Handle task outcomes, cancellation, `onError`, and restart keys               | `@understudy-build/fsm`                                     | [Tasks, results, and cancellation](docs/work.md)             |
| Set timeouts, absolute deadlines, debounce edits, or queue auto-saves         | `@understudy-build/fsm`, `@understudy-build/fsm/activities` | [Timers and auto-save](docs/timing.md)                       |
| Subscribe to streams (`watch`), run dynamic `batch`es, or release `resource`s | `@understudy-build/fsm/activities`                          | [Specialized work](docs/activities.md)                       |
| Write one generic machine for any data type                                   | `@understudy-build/fsm`                                     | [Generic machines](docs/api.md#reuse-a-machine-for-any-type) |
| Follow multi-state flows (`waitFor`), skip states (`when`), or `emit` outputs | `@understudy-build/fsm/workflow`                            | [Workflows and observers](docs/workflows.md)                 |
| Share events/work (`group`, `nest`, `history`), run `child`ren or `parallel`  | `@understudy-build/fsm/compose`                             | [Composition](docs/composition.md)                           |
| Use React, Vue, Svelte, or Solid hooks and share actors across components     | `@understudy-build/fsm/react`, `vue`, `svelte`, `solid`     | [UI frameworks](docs/frameworks.md)                          |
| Validate untrusted input (`f.schema`) or persist snapshots and child trees    | `@understudy-build/fsm`, `@understudy-build/fsm/persist`    | [Schemas and persistence](docs/persistence.md)               |
| Ask why a screen is stuck or turn a bug report into a replayable test         | `@understudy-build/fsm/inspect`                             | [Ask a machine or an actor](docs/inspection.md)              |
| Inspect live diagrams, try events on a copy, and edit TypeScript visually     | `@understudy-build/fsm/visual`                              | [See, try and edit a machine](docs/visual.md)                |
| Reproduce race conditions, explore schedules, or check reachability           | `@understudy-build/fsm/verify`                              | [Testing and verification](docs/testing.md)                  |

For library development, see the [commands](docs/development.md), [design and bundle costs](docs/design.md) and [corpus lessons](docs/corpus.md).

## License

MIT
