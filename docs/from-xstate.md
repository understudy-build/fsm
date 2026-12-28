# Coming from XState

Keep your states and events. Move each field of `context` to the states that need it and each invoked service to the state that owns its lifetime. See the [translation map](#quick-translation-map) for individual APIs.

## Move data from `context` into states

A search needs a city while `loading`, a place when `ready` and an error when `failed`. The service signature and the error mapper give each state its own fields. Selecting `input: "city"` keeps the event payload as `{ city: string }`.

```ts
import * as f from "@understudy-build/fsm"

async function lookup(city: string, { signal }: f.TaskScope) {
  signal.throwIfAborted()
  return { place: `${city} center` }
}

const search = f.machine("idle", {
  idle: { search: "loading" },
  // TypeScript infers { city: string } for loading and every search event.
  loading: {
    search: f.to("loading"), // Like reenter: true, this restarts the lookup.
    cancel: "idle",
    lookup: f.run(lookup, {
      input: "city",
      done: "ready",
      fail: f.to("failed", (_, error) => ({ error: String(error) })),
    }),
  },
  ready: { search: "loading" }, // The result supplies { place: string }.
  failed: { search: "loading" }, // The mapper supplies { readonly error: string }.
})

const app = f.actor(search)
const result = await app.view.send.search({ city: "Lyon" }).tasks.lookup
console.log(result) // { status: "done", value: { place: "Lyon center" } }
console.log(app.get()) // { state: "ready", data: { place: "Lyon center" } }
app.stop()
```

A bare `done` target stores the service result. To keep the original city alongside the place, [use a mapper](work.md#give-an-inline-handler-its-data-type) that returns both fields.

## Quick translation map

If you use the [XState v6 beta](https://stately.ai/docs/xstate/v6/xstate-v5-to-v6), look up `createAsyncLogic` under `fromPromise` and `createCallbackLogic` under `fromCallback`. When porting a context patch, return the complete next state data from your mapper.

In [XState v6](https://stately.ai/docs/xstate/v6/typescript), `snapshot.matches(...)` can narrow context and `actor.trigger` gets its event types from `schemas.events`. In fsm, [narrowing one view](api.md#narrow-a-live-view) narrows both `view.data` and `view.send`. TypeScript rejects `view.send.cancel()` in `idle` even though `loading` handles it.

| XState v5                                            | `@understudy-build/fsm`                                                     | Notes                                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `setup({ ... }).createMachine({ ... })`              | `f.machine(initial, states)`                                                | No separate `setup()` call or `types: {} as ...` block                         |
| Shared `context`                                     | [Inferred data per state](work.md#infer-state-data-from-a-service)          | Use `f.on(f.data<Data>, handlers)` to specify a type                           |
| `on: { CANCEL: "idle" }`                             | `cancel: "idle"`                                                            | A bare target forwards the payload. Use `f.discard` to ignore it               |
| Targetless `assign(...)`                             | `f.stay((data, payload) => nextData)`                                       | Keeps the visit. Work can restart when its key or condition changes            |
| `{ target: "loading", reenter: true }`               | `f.to("loading", ...)`                                                      | Re-entering the same state must use `f.to(...)` so restarts are always visible |
| Guarded array `[{ guard, target }, ...]`             | `[f.to("next", (d) => ok ? val : f.skip), ...]`                             | Return `f.skip` to try the next branch. Return `f.refuse(reason)` to stop      |
| `invoke: { src: fromPromise(...), onDone, onError }` | `f.run(service, { input, done, fail })`                                     | Use `f.task({ input, done, fail })` to require a binding from the actor        |
| `after: { 5000: "failed" }`                          | `f.after(5_000, "failed")`                                                  | Cancels automatically when leaving or re-entering the state                    |
| `invoke: { src: fromCallback(...) }`                 | `watch` (`@understudy-build/fsm/activities`)                                | Open-ended streams, sockets, or per-key subscriptions                          |
| `always: [{ guard, target }]`                        | `when(predicate, next)` (`@understudy-build/fsm/workflow`)                  | Runs automatically on entry. Skipped states never start tasks                  |
| `emit(...)` + `actor.on(...)`                        | `emit(nextData, output)` + `onOutput` (`@understudy-build/fsm/workflow`)    | TypeScript requires `onOutput` whenever a machine emits                        |
| `createActor(m).start()`                             | `f.actor(m, { tasks })`                                                     | Starts immediately by default                                                  |
| `actor.send({ type: "SAVE", title })`                | `view.send.save({ title })` or `app.attempt("save", { title })`             | Capture a UI action from the view. Use `attempt` for sockets and queues        |
| `snapshot.matches("loading")`                        | `view.state === "loading"` or `view.is("loading")`                          | Use `view.match({ ... })` for exhaustive rendering                             |
| `snapshot.can({ type: "SUBMIT" })`                   | `view.accepts("submit")` / `app.can("submit")`                              | `accepts` checks the state only. `can` also runs guards and schemas            |
| `const [state, send] = useMachine(m)`                | `const view = useMachine(m, { tasks })` (`@understudy-build/fsm/react`)     | One `view` holds `state`, `data`, and visit-bound `send`                       |
| `useSelector(actorRef, fn)`                          | `useActor(actor, fn)` (`@understudy-build/fsm/react`)                       | Vue, Svelte, and Solid export the same `useMachine` and `useActor`             |
| Nested `states` + `type: "history"`                  | `nest` + `history` (`@understudy-build/fsm/compose`)                        | Or use `group` to share events/work without changing state names               |
| Invoked / spawned child machine                      | `child` / `join` (`@understudy-build/fsm/compose`)                          | Parent owns the child's lifetime. `join` waits for multiple children           |
| `type: "parallel"`                                   | `parallel` (`@understudy-build/fsm/compose`)                                | Regions commit together in one atomic step                                     |
| `actor.getPersistedSnapshot()`                       | `persist.snapshot(m)` / `persist.tree(m)` (`@understudy-build/fsm/persist`) | Versioned JSON with Standard Schema validation and migrations                  |

## Translate `assign` and guards

Use `f.stay` for a targetless update. Return the complete next value. The visit continues, and any work whose key and condition stay the same keeps running.

In an ordered list of branches, return `f.skip` to try the next branch. Return `f.refuse(reason)` to stop and tell the caller why the event failed.

```ts
import * as f from "@understudy-build/fsm"

const form = f.machine(
  { state: "draft", data: { title: "", attempts: 0 } },
  {
    draft: f.on(f.data<{ title: string; attempts: number }>, {
      // f.stay((currentData, eventPayload) => nextData) updates the same visit.
      edit: f.stay((data, title: string) => ({ ...data, title })),

      // Branches run top to bottom until one returns data or f.refuse(...).
      submit: [
        // Return f.skip to move on to the next branch.
        f.to("submitted", ({ title }) => (title.trim() ? { title: title.trim() } : f.skip)),
        // f.refuse stops the chain and reports a typed reason to the caller.
        f.stay(({ attempts }) => (attempts >= 2 ? f.refuse("too many empty tries") : f.skip)),
        f.stay(({ title, attempts }) => ({ title, attempts: attempts + 1 })),
      ],
    }),
    submitted: {}, // TypeScript infers { readonly title: string } from the successful branch.
  },
)

const app = f.actor(form)
app.view.send.submit?.() // attempts: 1
app.view.send.submit?.() // attempts: 2
console.log(app.view.send.submit?.()) // { status: "refused", reason: "too many empty tries" }

app.view.send.edit?.("  Release notes  ")
console.log(app.view.send.submit?.().status) // accepted
console.log(app.get()) // { state: "submitted", data: { title: "Release notes" } }
```

## Bind actions to a visit

A close button should close the document it was rendered for. [Narrow the view](api.md#narrow-a-live-view) to `editing` to get a typed `close` action. Capture that action so a late click returns `stale` if another document has opened, even when the state name is still `editing`.

```ts
import * as f from "@understudy-build/fsm"

const editor = f.machine("idle", {
  idle: { open: "editing" },
  editing: f.on(f.data<{ doc: string }>, {
    open: f.to("editing"), // re-enters editing -> starts a new visit
    close: "idle",
  }),
})

const app = f.actor(editor)
app.view.send.open({ doc: "doc-1" })

const view = app.view
if (view.is("editing")) {
  const close = view.send.close
  view.send.open({ doc: "doc-2" })

  console.log(close()) // { status: "stale" }
  console.log(app.get()) // { state: "editing", data: { doc: "doc-2" } }
}

console.log(app.attempt("close").status) // accepted
console.log(app.get()) // { state: "idle" }
app.stop()
```

Use `actor.attempt` for external events that should reach whichever state is active at delivery. Like XState’s `actor.send`, it targets the actor independently of the view.

## What replaces XState's `entry` and `exit` actions?

Keep transition functions pure so you can test and replay them without repeating side effects. Choose where to run an effect by what starts and stops it.

| Side effect in XState                                | Pattern in `@understudy-build/fsm`                                                                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Fetch data, start a timer, or subscribe on `entry`   | `f.run`, `f.task`, `f.after`, `watch` or `resource` on the state                                                                       |
| Navigate, close a modal, or toast after a click      | `const res = await view.send.submit().tasks.save; if (res.status === "done") ...`                                                      |
| Notify the app when a timer or background task fires | `emit(nextData, event)` inside a transition + `onOutput` on `f.actor` ([workflows](workflows.md#report-a-transition-without-a-caller)) |
| Update UI state on `entry`                           | Compute the target state's `data` inside `f.to("next", (prev, input) => ...)`                                                          |

## React hook comparison

When porting a component from `@xstate/react`, replace the `[snapshot, send]` pair with a single view. Each `view.match` branch gets the data and actions for that state.

```tsx
import * as f from "@understudy-build/fsm"
import { useMachine } from "@understudy-build/fsm/react"

async function loadText(url: string, { signal }: f.TaskScope) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.text()
}

const loader = f.machine("idle", {
  idle: { load: "loading" },
  loading: {
    cancel: "idle",
    fetch: f.run(loadText, { input: "url", done: "ready", fail: "idle" }),
  },
  ready: { load: "loading" },
})

export function Preview({ url }: { url: string }) {
  // The hook infers load's { url: string } payload and the string data in ready.
  const view = useMachine(loader)
  return view.match({
    idle: ({ send }) => <button onClick={() => send.load({ url })}>Load</button>,
    loading: ({ send }) => <button onClick={() => send.cancel()}>Cancel</button>,
    ready: ({ data }) => <pre>{data}</pre>,
  })
}
```

For a service passed as a prop, see [the React form](frameworks.md#build-a-form-in-react).

## Validate data on entry

Use `f.schema` with a synchronous [Standard Schema v1](https://standardschema.dev/schema) validator. Events and task results supply the schema’s input. Handlers and `view.data` see its parsed output. Invalid input leaves the current state active. Invalid task replies also reach `onError`.

Install Valibot with `pnpm add valibot` to run this example.

```ts
import * as f from "@understudy-build/fsm"
import * as v from "valibot"

const orderInput = v.pipe(
  v.object({
    units: v.pipe(v.string(), v.regex(/^\d+$/), v.transform(Number)),
    note: v.optional(v.string(), ""),
  }),
)

const cart = f.machine("empty", {
  empty: { add: "filled" },
  // Input payload accepts `{ units: string; note?: string }`.
  // Stored state data is `{ units: number; note: string }`.
  filled: f.on(f.schema(orderInput), { clear: "empty" }),
})

const app = f.actor(cart)
app.view.send.add?.({ units: "3" })
console.log(app.get()) // { state: "filled", data: { units: 3, note: "" } }

app.view.send.clear?.()
const step = app.view.send.add?.({ units: "abc" })
if (step?.status === "refused") {
  // TypeScript infers f.Invalid<"filled"> from the Valibot schema.
  console.log(step.reason.issues.length) // 1
}
console.log(app.get().state) // empty
app.stop()
```

If the schema transforms its input, [provide an encoder](persistence.md#migrate-versions-and-encode-non-json-values) when the stored output cannot serve as input on restore.

## Check the translation

Use `f.task` when each caller must supply a service. The [packed consumer tests](development.md#commands) check every `@ts-expect-error` below on TypeScript 5.9, 6.0 and 7.1.

```ts
import * as f from "@understudy-build/fsm"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.on(f.data<{ city: string }>, {
    cancel: "idle",
    // TypeScript infers the required lookup signature from loading.city and ready.
    lookup: f.task({ input: "city", done: "ready", fail: "failed" }),
  }),
  ready: f.on(f.data<{ place: string }>, { search: "loading" }),
  failed: { search: "loading" },
})

// Compile-time guarantees (kept in an uncalled function so this snippet also runs cleanly):
function compileTimeChecks(app: f.ActorOf<typeof search>, view: f.ViewOf<typeof search>) {
  // 1. State-legal events and per-state data (no global nullable context)
  if (view.state === "ready") {
    // @ts-expect-error `ready` does not accept `cancel`
    view.send.cancel()
    // @ts-expect-error `city` belongs to `loading`, not `ready`
    void view.data.city
  }

  // 2. Exhaustive UI matching: forgetting `failed` will not compile
  // @ts-expect-error Handle state 'failed' or add 'otherwise'
  view.match({ idle: () => 0, loading: () => 1, ready: () => 2 })

  // 3. Required task implementations and inferred return types
  // @ts-expect-error missing required `tasks.lookup`
  f.actor(search)
  // @ts-expect-error lookup must return `{ place: string }`, not `{ place: number }`
  f.actor(search, { tasks: { lookup: async () => ({ place: 123 }) } })

  // 4. Task replies are private: callers cannot forge `lookup.done`
  // @ts-expect-error private reply event cannot be sent externally
  app.attempt("lookup.done", { place: "Paris" })

  // 5. Excess-property check even on variables (no extra fields leaking into state)
  const payload = { city: "Paris", secret: true }
  // @ts-expect-error Unknown field 'secret'
  search.next.search(payload)

  // 6. Unreachable states fail to compile
  // @ts-expect-error No event leads to 'orphan'
  f.machine("idle", { idle: { go: "done" }, done: {}, orphan: {} })

  // 7. Ambiguous self-transition fails: must pick f.stay() or f.to("editing")
  // @ts-expect-error Use stay() to update or to('editing') to restart
  f.machine("editing", { editing: { edit: "editing" } })

  // 8. Tasks in mutable states must declare `input` or `key` so stale replies cannot land
  f.machine("idle", {
    idle: { search: "loading" },
    // @ts-expect-error Declare input or key at loading.lookup
    loading: f.on(f.data<{ city: string }>, {
      edit: f.stay(),
      lookup: f.task({ done: "ready", fail: "idle" }),
    }),
    ready: f.data<string>,
  })
}
void compileTimeChecks
```
