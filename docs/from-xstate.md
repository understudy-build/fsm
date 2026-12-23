# Coming from XState v5 / v6

If you already know XState, you know most of `@local/fsm`. Both model a workflow as named states, events that move between them, and async work tied to the active state.

Five design differences explain almost everything else:

1. **No global `context`.** Each state declares its own typed `data`. Data from `loading` disappears when you enter `ready`, so you do not carry optional fields across states.
2. **No `on`, `invoke`, or `setup` wrappers.** Events, tasks, and timers sit flat inside each state object.
3. **Sends are tied to the screen (`view`).** `view.send` only exposes events valid in the current state, and clicks from an older render return `{ status: "stale" }` instead of affecting a newer state.
4. **Sends return awaitable task promises.** `await view.send.submit().tasks.save` waits for the task started by that click, with no callback plumbing.
5. **No `entry` or `exit` action hooks.** Side effects live in scoped work (`f.task`, `watch`, `resource`), next to the `send` call, or in `emit` + `onOutput`.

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
