# Type inference

Start with a plain state. TypeScript infers its data from incoming mappers, `f.run` results, `f.schema` outputs, watches, and child exits, falling back to `f.run` parameters when nothing else supplies data. Use `f.data<T>` to fix the type when an inline handler needs it. [`f.returns(fn)`](../work.md#give-an-inline-handler-its-data-type) takes the type from a function, and `f.discard` keeps the state empty.

```ts
import * as f from "@understudy-build/fsm"

async function chargeCard(cents: number) {
  return { receipt: `rcpt_${cents}` }
}

// No f.data<T> annotations: every state, event, task, and refusal type is inferred.
const checkout = f.machine("idle", {
  idle: {
    pay: f.to("paying", (_, cents: number) => (cents > 0 ? cents : f.refuse("invalid amount"))),
    retry: "paying", // Inferred as (cents: number) from paying; cannot refuse.
  },
  paying: {
    cancel: "idle",
    // chargeCard types paying as number and paid as { receipt: string }.
    charge: f.run(chargeCard, { done: "paid", fail: "failed" }),
  },
  paid: {},
  failed: { retry: "paying" },
})

const app = f.actor(checkout)
const { view } = app

if (view.is("idle")) {
  // Only idle's events exist here; view.send.cancel is a compile error.
  const bad = view.send.pay(0)
  if (bad.status === "refused") {
    // TypeScript infers "invalid amount" here and narrows bad.tasks.charge to refused too.
    console.log(bad.reason) // invalid amount
    console.log((await bad.tasks.charge).status) // refused
  }

  // retry cannot refuse, so its status is "accepted" | "queued" | "stale" (no "refused").
  const ok = view.send.retry(2500)
  if (ok.status === "accepted") {
    // Narrowing to "accepted" drops "stale" from ok.tasks.charge.
    const reply = await ok.tasks.charge
    if (reply.status === "done") console.log(reply.value.receipt) // rcpt_2500
  }
}

if (app.view.is("paid")) {
  console.log(app.view.data.receipt) // rcpt_2500
}
app.stop()
```

| Inferred automatically              | What TypeScript enforces                                                                                                                                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| State data and event payloads       | Direct transitions inherit the destination's input type and reject undeclared fields even on variables ([choose what enters state](../api.md#choose-what-enters-state)).                                                                  |
| State-legal `view.send` methods     | Narrowed views expose only that state's events; unnarrowed views type state-specific events as optional (`view.send.cancel?.()`).                                                                                                         |
| Per-send refusals and schema errors | Each `view.send.<event>()` includes only the `f.refuse(...)` reasons and `f.Invalid<State>` errors that specific transition can reach.                                                                                                    |
| Per-send `tasks` and `settled`      | Each send exposes promises only for tasks its target states can start, adding `"skipped"` only for guarded/branched tasks and `"refused"` only when that send can refuse ([refused and stale sends](../work.md#refused-and-stale-sends)). |
| Narrowed follow-up outcomes         | Narrowing `step.status` narrows `step.tasks`, `step.settled`, and `waitFor(step, ...)`.                                                                                                                                                   |

See [inferring from services](../work.md#infer-state-data-from-a-service), [generic machines](#reuse-a-machine-for-any-type), and [deriving helper types](#derive-types-from-a-machine).

## Reuse a machine for any type

The [picker](../../examples/picker.ts) uses one type parameter for the items returned by a search and the item a user can pick.

```ts
import * as f from "@understudy-build/fsm"

function createPicker<Item>(search: (query: string) => Promise<Item[]>) {
  const picker = f.machine("closed", {
    closed: { type: "searching" }, // TypeScript infers a string argument from search.
    searching: {
      type: f.to("searching"),
      search: f.run(search, { done: "open", fail: "failed" }),
    },
    open: { type: "searching", pick: "picked" }, // TypeScript infers Item[] for open.
    // The user supplies one item. Declaring it here also types pick(item).
    picked: f.on(f.data<Item>, { type: "searching" }),
    failed: { type: "searching" },
  })
  return f.actor(picker)
}

// TypeScript infers Item as { title: string; year: number }.
const books = createPicker(async (query: string) => [{ title: query, year: 1998 }])
await books.view.send.type("Paris").tasks.search

const found = books.view
if (found.is("open") && found.data[0]) found.send.pick(found.data[0])
const chosen = books.view
if (chosen.is("picked")) console.log(chosen.data.year) // 1998
books.stop()
```

TypeScript checks the machine once while `T` is still generic (catching typos, missing tasks, and type mismatches immediately). Generic caveats:

- Records containing `T` (like `{ value: T }`) still get excess-property checks; a bare `T` only checks assignability.
- A state or event typed `T` always requires an argument inside the generic function (pass `undefined` if `T` can be `undefined`); callers instantiating `T = void` can omit it.
- Helpers that inspect literal keys or union tags (`match` on a task result, or string field names on `batch`, keyed `watch`, or keyed `child`) reject an open `T`. Use `done` and selector functions (`batch<Row>()(({ ids }) => ids, routes)`) instead. Task `input` accepts any field of `T`'s constraint.
- `f.TaskScope<P>` omits `push` while `P` is generic. Declare the task inline or type the scope parameter as `{ push: (value: P) => void }`.

## Derive types from a machine

`M` is `typeof myMachine` (for example `f.TaskOf<typeof drafts, "save">`), and `K` is a state or group name:

| Type                             | Resolves to                                                                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `f.StateOf<M>`                   | Union of all `{ state, data }` snapshots.                                                                                                  |
| `f.EventOf<M>`                   | Union of all `{ type, data }` events. `f.EventOf<typeof actor>` excludes `internal` events.                                                |
| `f.DataOf<M, K>`                 | Stored `data` of state `K` (or union of member states for a group).                                                                        |
| `f.InputOf<M, K>`                | Entry payload before any `f.schema` transform (`nest` uses its initial state; `group` uses any member).                                    |
| `f.Invalid<K>`                   | Schema refusal reason with `type: "invalid"`, destination `state: K` and `issues: readonly f.Issue[]`.                                     |
| `f.ReasonOf<M>`                  | Union of domain refusals and schema validation reasons.                                                                                    |
| `f.ViewOf<M, K>`                 | Live view type (omit `K` for all states).                                                                                                  |
| `f.ActorOf<M>`                   | Actor type returned by `f.actor(machine, ...)`.                                                                                            |
| `f.TasksOf<M>`, `f.TaskOf<M, N>` | Object of all task functions, or one task by name. A [`resource`](../activities.md#compensating-resource-cleanup) adds `"<name>.release"`. |

Subpath helper types:

| Type                                                                          | Import from                        | Resolves to                                                      |
| ----------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------- |
| [`OutputOf<M>`](../workflows.md#report-a-transition-without-a-caller)         | `@understudy-build/fsm/workflow`   | Union of `emit(...)` outputs.                                    |
| [`WatchesOf<M>`, `WatchOf<M, N>`](../activities.md#streams-and-subscriptions) | `@understudy-build/fsm/activities` | All watch runners, or one by name.                               |
| [`ChildOf<M>`](../composition.md#share-a-child-across-states)                 | `@understudy-build/fsm/compose`    | Child actor handle (same as an actor, without `stop`).           |
| [`TreeOf<M>`](../composition.md#step-a-child-tree-without-an-actor)           | `@understudy-build/fsm/compose`    | Immutable parent + children tree returned by `position(model)`.  |
| [`RegionData<P>`](../composition.md#run-regions-that-share-events)            | `@understudy-build/fsm/compose`    | Snapshot record of a `parallel` state (`{ door: typeof door }`). |

## Use existing state and event types

Most machines let TypeScript infer states and events from the table. When your codebase already defines explicit state and event types, pass them as a contract to `f.machine<Contract>()({ ... })` (see [`benchmarks/table-payment.ts`](https://github.com/understudy-build/fsm/blob/da5ba4b749bb03bbdb01776d29aeac042726b8e4/benchmarks/table-payment.ts)). Use `void` for states or events without data; `output` is optional too:

```ts
import * as f from "@understudy-build/fsm"

type Contract = {
  state: { open: { price: number | null }; sold: { price: number } }
  event: { quote: number; buy: void }
  reason: "no price"
}

const desk = f.machine<Contract>()({
  initial: { state: "open", data: { price: null } },
  // `internal` events work in pure steps and replay, but actors hide them from view.send and reject them in attempt.
  internal: ["quote"],
  states: {
    open: {
      quote: f.stay((_, price) => ({ price })),
      buy: f.to("sold", ({ price }) => (price === null ? f.refuse("no price") : { price })),
    },
    sold: {},
  },
})

console.log(f.actor(desk).view.send.buy?.()) // { status: "refused", reason: "no price" }
```

- A bare target forwards the payload if the destination [accepts data](../api.md#choose-what-enters-state). Use `f.to("ready", mapper)` to compute the value.
- Inferred machines also accept `internal` alongside `starts`: `f.machine({ initial, states, internal })`. Tasks, timers, watches, children, and joins automatically keep their own reply events private.
- On schema states, `event` types the raw input and `state` types the parsed output.
