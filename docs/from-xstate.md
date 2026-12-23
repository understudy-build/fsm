# Coming from XState v5 / v6

If you already know XState, you know most of `@local/fsm`. Both model a workflow as named states, events that move between them, and async work tied to the active state.

Five design differences explain almost everything else:

1. **No global `context`.** Each state declares its own typed `data`. Data from `loading` disappears when you enter `ready`, so you do not carry optional fields across states.
2. **No `on`, `invoke`, or `setup` wrappers.** Events, tasks, and timers sit flat inside each state object.
3. **Sends are tied to the screen (`view`).** `view.send` only exposes events valid in the current state, and clicks from an older render return `{ status: "stale" }` instead of affecting a newer state.
4. **Sends return awaitable task promises.** `await view.send.submit().tasks.save` waits for the task started by that click, with no callback plumbing.
5. **No `entry` or `exit` action hooks.** Side effects live in scoped work (`f.task`, `watch`, `resource`), next to the `send` call, or in `emit` + `onOutput`.

## Why `@local/fsm` over XState v5?

XState v5 is a full SCXML statechart engine. `@local/fsm` targets everyday TypeScript app and UI workflows with three main advantages: **stricter compile-time guarantees** (catching bugs XState v5 lets through), **built-in Standard Schema v1 validation** (`f.schema`), and a **pay-as-you-go bundle** that starts at **1.3 kB gzip** instead of shipping the whole statechart runtime up front.

### Type safety XState v5 cannot check

| Bug caught at compile time in `@local/fsm`         | What happens in XState v5                                                      |
| -------------------------------------------------- | ------------------------------------------------------------------------------ |
| Reading `loading`'s `city` while in `ready`        | Shared `context` keeps every field across all states (usually optional)        |
| Sending `cancel` while in `ready`                  | `actor.send({ type: "CANCEL" })` compiles in any state and silently ignores it |
| Forgetting a state when rendering UI               | `state.matches(...)` chains do not flag newly added states                     |
| Leaving an unreachable / dead state in the machine | Compiles with no warning                                                       |
| Ambiguous self-transition (`edit: "editing"`)      | Easy to confuse in-place update (`f.stay`) with restarting work (`f.to`)       |
| Updating state during a task without a restart key | In-flight `invoke` can quietly settle onto newer data                          |
| Passing an object variable with undeclared fields  | `assign(({ event }) => event)` copies extra keys into `context`                |
| Forging a task/timer reply from outside            | Internal/reply events live on the same `send` channel                          |
| Missing or mistyped task implementation at startup | Requires manual `setup({ types, actors })` wiring                              |
| Generic reusable machines (`createPicker<T>()`)    | `setup({ types })` cannot preserve an open type parameter `T` without casts    |

Every `@ts-expect-error` below is checked by TypeScript 5.9, 6.0, and 7.0 with zero `setup()` or `types: {} as ...` boilerplate:

```ts
import * as f from "@local/fsm"

const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<{ city: string }>()({
    cancel: "idle",
    lookup: f.task({ input: "city", done: "ready", fail: "failed" }),
  }),
  ready: f.state<{ place: string }>()({ search: "loading" }),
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
  // @ts-expect-error MissingCases<"failed">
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
    loading: f.state<{ city: string }>()({
      edit: f.stay(),
      lookup: f.task({ done: "ready", fail: "idle" }),
    }),
    ready: f.state<string>(),
  })
}
void compileTimeChecks
```

### Built-in Standard Schema v1 validation

XState v5 leaves runtime validation to user code inside guards and `assign`. `@local/fsm` accepts any synchronous [Standard Schema v1](https://standardschema.dev/schema) validator (`zod`, `valibot`, `arktype`, etc.) directly on a state via `f.schema(validator)`:

- **Separate input and output types**: events take the schema's raw input type (e.g. `{ count: string }`), while `view.data` and outgoing transitions see the parsed output (`{ count: number }`).
- **Reject before commit**: invalid data throws `f.ValidationError` with `error.issues` and leaves the actor in its previous state.
- **Zero validator lock-in or bundle overhead**: `@local/fsm` ships no validator dependency, and `f.schema` tree-shakes completely out of bundles that only use `f.state<T>()`.
- **Reused by persistence**: `persist.snapshot(machine)` automatically validates and restores snapshots using the same `f.schema` declarations.

```ts
import * as f from "@local/fsm"
import * as v from "valibot" // Zod, ArkType, or any Standard Schema v1 library works identically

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
  filled: f.schema(orderInput)({ clear: "empty" }),
})

const app = f.actor(cart)
app.view.send.add?.({ units: "3" })
console.log(app.get()) // { state: "filled", data: { units: 3, note: "" } }

app.view.send.clear?.()
try {
  // Invalid input throws f.ValidationError before committing and leaves `app` in `empty`.
  app.view.send.add?.({ units: "abc" })
} catch (error) {
  if (error instanceof f.ValidationError) console.log(error.issues.length) // 1
}
console.log(app.get().state) // empty
```

See [Schemas and persistence](persistence.md) for async wire decoding (`persist.decode`), version migrations, and validating task results.

### Bundle size (pay-as-you-go)

In XState v5, `createMachine` ships the full statechart engine (nested states, history, parallel regions, spawning, tags, SCXML resolution) even for a small screen — roughly **14–15 kB gzipped** for `xstate` core (~11 kB gzipped for `createMachine` alone, plus `@xstate/react`).

In `@local/fsm`, every feature is tree-shaken by subpath and verified in both esbuild and Vite ([full size breakdown](design.md#bundle-costs), ES2022 browser ESM, gzip -9, zero runtime dependencies):

| What you import                                                | Minified |   Gzip | What stays out of your bundle                                        |
| -------------------------------------------------------------- | -------: | -----: | -------------------------------------------------------------------- |
| `machine` (pure transitions, no actor)                         |   2.6 kB | 1.3 kB | Actor runtime, task scheduler, schemas, groups, children, parallel   |
| `machine` + `actor` (sync state + live view)                   |   6.6 kB | 3.1 kB | Async task/timer scheduler, schemas, all subpaths                    |
| `machine` + `useMachine` (`@local/fsm/react`, sync)            |   7.6 kB | 3.5 kB | Async scheduler (`useActor` alone is **0.3 kB gzip**)                |
| `machine` + `actor` + `f.task` + `f.after` (full async screen) |  12.0 kB | 5.6 kB | Schemas, `group`/`nest`/`child`/`parallel`, `watch`/`batch`, persist |
| All `@local/fsm` core exports                                  |  13.8 kB | 6.2 kB | All optional subpaths                                                |
| `machine` + `actor` + `parallel` (`@local/fsm/compose`)        |  18.0 kB | 8.0 kB | `child`/`join`, `persist`, `inspect`, `visual`                       |

Dev tools (`@local/fsm/inspect` and `@local/fsm/visual`) add **0 B** to production bundles unless imported directly.

## Quick translation map

| XState v5 / v6                                       | `@local/fsm`                                                        | Notes                                                                          |
| ---------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `setup({ ... }).createMachine({ ... })`              | `f.machine(initial, states)`                                        | No separate `setup()` call or `types: {} as ...` block                         |
| Shared `context`                                     | `f.state<Data>()({ ... })` per state                                | Each state owns its own `data`; states without data are plain `{ ... }`        |
| `on: { CANCEL: "idle" }`                             | `cancel: "idle"`                                                    | Flat keys on the state; bare target copies event payload into target's `data`  |
| Targetless `assign(...)`                             | `f.stay((data, payload) => nextData)`                               | Updates data without restarting running tasks or timers                        |
| `{ target: "loading", reenter: true }`               | `f.to("loading", ...)`                                              | Re-entering the same state must use `f.to(...)` so restarts are always visible |
| Guarded array `[{ guard, target }, ...]`             | `[f.to("next", (d) => ok ? val : f.skip), ...]`                     | Return `f.skip` to try the next branch; return `f.refuse(reason)` to stop      |
| `invoke: { src: fromPromise(...), onDone, onError }` | `f.task({ input, done, fail })`                                     | Pass plain async functions in `tasks: { ... }`; aborted via `AbortSignal`      |
| `after: { 5000: "failed" }`                          | `f.after(5_000, "failed")`                                          | Cancels automatically when leaving or re-entering the state                    |
| `invoke: { src: fromCallback(...) }`                 | `watch` (`@local/fsm/activities`)                                   | Open-ended streams, sockets, or per-key subscriptions                          |
| `always: [{ guard, target }]`                        | `when(predicate, next)` (`@local/fsm/workflow`)                     | Runs automatically on entry; skipped states never start tasks                  |
| `emit(...)` + `actor.on(...)`                        | `emit(nextData, output)` + `onOutput` (`@local/fsm/workflow`)       | TypeScript requires `onOutput` whenever a machine emits                        |
| `createActor(m).start()`                             | `f.actor(m, { tasks })`                                             | Starts immediately — there is no `.start()` call                               |
| `actor.send({ type: "SAVE", title })`                | `app.view.send.save({ title })` or `app.attempt("save", { title })` | `view.send` rejects stale UI clicks; `attempt` is for sockets and queues       |
| `state.matches("loading")`                           | `view.state === "loading"` or `view.is("loading")`                  | Use `view.match({ ... })` for exhaustive rendering                             |
| `state.can({ type: "SUBMIT" })`                      | `view.accepts("submit")` / `app.can("submit")`                      | `accepts` checks the state only; `can` also runs guards and schemas            |
| `const [state, send] = useMachine(m)`                | `const view = useMachine(m, { tasks })` (`@local/fsm/react`)        | One `view` holds `state`, `data`, and visit-bound `send`                       |
| `useSelector(actorRef, fn)`                          | `useActor(actor, fn)` (`@local/fsm/react`)                          | Vue, Svelte, and Solid export the same `useMachine` and `useActor`             |
| Nested `states` + `type: "history"`                  | `nest` + `history` (`@local/fsm/compose`)                           | Or use `group` to share events/work without changing state names               |
| Invoked / spawned child machine                      | `child` / `join` (`@local/fsm/compose`)                             | Parent owns the child's lifetime; `join` waits for multiple children           |
| `type: "parallel"`                                   | `parallel` (`@local/fsm/compose`)                                   | Regions commit together in one atomic step                                     |
| `actor.getPersistedSnapshot()`                       | `persist.snapshot(m)` / `persist.tree(m)` (`@local/fsm/persist`)    | Versioned JSON with Standard Schema validation and migrations                  |

## 1. Per-state data instead of global `context`

In XState, one `context` object spans every state, so fields like `city`, `place`, and `error` stay optional even when only one state needs them:

```typescript
// XState v5
const search = setup({
  types: {} as {
    context: { city?: string; place?: string; error?: string }
    events: { type: "SEARCH"; city: string } | { type: "CANCEL" }
  },
  actors: {
    lookup: fromPromise(({ input }: { input: string }) => fetchPlace(input)),
  },
}).createMachine({
  initial: "idle",
  context: {},
  states: {
    idle: {
      on: { SEARCH: { target: "loading", actions: assign({ city: ({ event }) => event.city }) } },
    },
    loading: {
      invoke: {
        src: "lookup",
        input: ({ context }) => context.city!, // still optional in the type
        onDone: { target: "ready", actions: assign({ place: ({ event }) => event.output }) },
        onError: { target: "failed", actions: assign({ error: ({ event }) => String(event.error) }) },
      },
      on: {
        SEARCH: {
          target: "loading",
          reenter: true,
          actions: assign({ city: ({ event }) => event.city }),
        },
        CANCEL: "idle",
      },
    },
    ready: {
      on: { SEARCH: { target: "loading", actions: assign({ city: ({ event }) => event.city }) } },
    },
    failed: {
      on: { SEARCH: { target: "loading", actions: assign({ city: ({ event }) => event.city }) } },
    },
  },
})
```

In `@local/fsm`, each state declares only the data it holds. When `ready` is active, `view.data` is `{ place: string }` and nothing else:

```ts
import * as f from "@local/fsm"

const search = f.machine("idle", {
  // Bare target "loading" accepts loading's data type ({ city: string }) as the event payload.
  idle: { search: "loading" },

  // Double call ()() is a TypeScript workaround so TS checks state names inside the object.
  loading: f.state<{ city: string }>()({
    // Re-entering the same state requires f.to(...) (XState's reenter: true).
    // A bare "loading" here is a compile error so you cannot restart work by accident.
    search: f.to("loading"),
    cancel: "idle",
    // Like XState invoke + fromPromise. Aborts automatically when leaving or re-entering loading.
    lookup: f.task({
      input: "city", // passes data.city to the lookup function
      done: "ready", // return type is inferred from ready: { place: string }
      fail: f.to("failed", (_, error) => ({ error: String(error) })),
    }),
  }),

  ready: f.state<{ place: string }>()({ search: "loading" }),
  failed: f.state<{ error: string }>()({ search: "loading" }),
})

// Starts running immediately — no .start() call.
// TypeScript requires every task declared in the machine.
const app = f.actor(search, {
  tasks: {
    async lookup(city, { signal }) {
      signal.throwIfAborted()
      return { place: `${city} center` }
    },
  },
})

// Every send returns a step with awaitable promises for tasks it can start.
const result = await app.view.send.search({ city: "Lyon" }).tasks.lookup
console.log(result) // { status: "done", value: { place: "Lyon center" } }
console.log(app.get()) // { state: "ready", data: { place: "Lyon center" } }
app.stop()
```

## 2. `f.stay`, `f.skip`, and `f.refuse` instead of `assign` and `guards`

In XState, an event checks named `guards` before running `actions: assign(...)`, and silently ignores the event when all guards fail.

In `@local/fsm`, the transition function decides directly:

- **`f.stay(...)`** updates the current state's data without restarting its tasks or timers (like XState's targetless `assign`).
- **`f.skip`** inside an array `[branch1, branch2]` falls through to the next branch (like a false XState guard).
- **`f.refuse(reason)`** rejects the event without changing state and returns `{ status: "refused", reason }` to the caller.

```ts
import * as f from "@local/fsm"

const form = f.machine(
  { state: "draft", data: { title: "", attempts: 0 } },
  {
    draft: f.state<{ title: string; attempts: number }>()({
      // f.stay((currentData, eventPayload) => nextData) keeps timers/tasks running.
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
    submitted: f.state<{ title: string }>(),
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

## 3. Visit-bound `view.send` vs XState's `actor.send`

In XState, `actor.send({ type: "CANCEL" })` works from anywhere, even if a button callback fired a split second after the screen moved to a new request.

In `@local/fsm`, `view.send` belongs to one **visit** (one stay in a state). Leaving or re-entering that state invalidates the old view's `send`:

```ts
import * as f from "@local/fsm"

const editor = f.machine("idle", {
  idle: { open: "editing" },
  editing: f.state<{ doc: string }>()({
    open: f.to("editing"), // re-enters editing -> starts a new visit
    close: "idle",
  }),
})

const app = f.actor(editor)
app.view.send.open({ doc: "doc-1" })

const staleView = app.view // captured while editing doc-1
app.view.send.open?.({ doc: "doc-2" }) // new visit for doc-2

// A late click from doc-1's screen does NOT close doc-2.
console.log(staleView.send.close?.()) // { status: "stale" }
console.log(app.get()) // { state: "editing", data: { doc: "doc-2" } }

// For external events (WebSockets, queues) with no UI view, use actor.attempt:
// works like XState's actor.send({ type: "close" }) against whichever state is active.
console.log(app.attempt("close").status) // accepted
console.log(app.get()) // { state: "idle" }
```

## 4. What replaces XState's `entry` and `exit` actions?

`@local/fsm` has no `entry` or `exit` side-effect callbacks. Keeping side effects out of transitions keeps every transition pure, synchronously testable, and safe to replay. Pick the pattern that matches your side effect:

| Side effect in XState                                | Pattern in `@local/fsm`                                                                                                                |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Fetch data, start a timer, or subscribe on `entry`   | `f.task`, `f.after`, `watch`, or `resource` on the state (auto-cleaned on exit)                                                        |
| Navigate, close a modal, or toast after a click      | `const res = await view.send.submit().tasks.save; if (res.status === "done") ...`                                                      |
| Notify the app when a timer or background task fires | `emit(nextData, event)` inside a transition + `onOutput` on `f.actor` ([workflows](workflows.md#report-a-transition-without-a-caller)) |
| Update UI state on `entry`                           | Compute the target state's `data` inside `f.to("next", (prev, input) => ...)`                                                          |

## 5. React hook comparison

In `@xstate/react`, you get `[state, send]` and check `state.matches(...)` and `state.context`. In `@local/fsm/react`, `useMachine` returns one `view` that pairs the narrowed state, its `data`, and its legal `send` methods:

```tsx
import * as f from "@local/fsm"
import { useMachine } from "@local/fsm/react"

const loader = f.machine("idle", {
  idle: { load: "loading" },
  loading: f.state<{ url: string }>()({
    cancel: "idle",
    fetch: f.task({ input: "url", done: "ready", fail: "idle" }),
  }),
  ready: f.state<string>()({ load: "loading" }),
})

export function Preview({ url }: { url: string }) {
  const view = useMachine(loader, {
    tasks: {
      // Inline functions stay up to date across renders without restarting running work.
      fetch: async (target, { signal }) => (await fetch(target, { signal })).text(),
    },
  })

  // Exhaustive match replaces chains of state.matches(...) checks.
  return view.match({
    idle: ({ send }) => <button onClick={() => send.load({ url })}>Load</button>,
    loading: ({ send }) => <button onClick={() => send.cancel()}>Cancel</button>,
    ready: ({ data }) => <pre>{data}</pre>,
  })
}
```

Ready to go deeper? Continue with [the Core API](api.md), [Tasks and cancellation](work.md), or [Composition (`group`, `nest`, `child`, `parallel`)](composition.md).
