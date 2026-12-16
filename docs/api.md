# Core API

[Install `@local/fsm`](../README.md#install) and import the core API with `import * as f from "@local/fsm"`. Start with [the opening search](../README.md#run-a-search).

| Question                               | Use                                                                          |
| -------------------------------------- | ---------------------------------------------------------------------------- |
| Test a transition without running work | `machine.next`, `machine.step`, `machine.attempt`                            |
| Update fields without ending the visit | [`f.stay`](#carry-data-refuse-actions-and-emit-outputs)                      |
| Reject an action with a typed reason   | [`f.refuse`](#carry-data-refuse-actions-and-emit-outputs)                    |
| Emit side effects after state commit   | [`f.emit`](#carry-data-refuse-actions-and-emit-outputs)                      |
| Narrow state, actions, and children    | [`f.observe`, `view.is`, `view.hasChild`, `view.match`](#narrow-a-live-view) |
| Reuse existing state and event unions  | [`f.machine<Contract>()`](#use-existing-state-and-event-types)               |
| Derive types for helpers or props      | [`StateOf`, `EventOf`, `TasksOf`, `ViewOf`](#derive-types-from-a-machine)    |

## Carry data, refuse actions, and emit outputs

```ts
import * as f from "@local/fsm"

const article = f.state<{ title: string }>()
const review = f.machine(
  { _tag: "draft", title: "" },
  {
    draft: article({
      edit: f.stay((_, { title }: { title: string }) => ({ title })),
      submit: f.to("pending", (draft) => {
        const title = draft.title.trim()
        if (!title) return f.refuse("missing title")
        return f.emit({ title }, { _tag: "notify", title })
      }),
    }),
    pending: article({}),
  },
)

const post = f.actor(review, {
  onOutput: { notify: ({ title }) => console.log("Review requested for", title) },
})
const draft = post.at("draft")!
console.log(draft.submit()) // { _tag: "refused", reason: "missing title" }
draft.edit({ title: "Field notes" })
draft.submit() // Review requested for Field notes
```

- `f.stay` updates fields while keeping the current visit alive, so captured `at()` actions remain valid.
- `f.refuse` leaves state unchanged without notifying subscribers.
- `f.emit` requires `onOutput` on the actor; outputs run in order after subscribers observe the commit.
- Keep mappers pure because `actor.can(event)` executes them too.
- `f.to`, `f.stay`, `f.emit`, and `initial` return the complete field set for the destination and reject excess properties at compile time, including on non-fresh variables; `_tag` is written last.

| Destination                                                | Surviving fields                                                                              |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Plain row (`closed: {}`)                                   | Only `_tag`.                                                                                  |
| `f.state<Fields>()`                                        | Mapped transitions (`f.to`, `f.stay`) only; bare string targets are rejected at compile time. |
| `f.state<Fields>().pick(["title"])`                        | Copies listed own keys from plain event objects for bare string targets.                      |
| `f.state(({ title }: { title: string }) => ({ title }))`   | Only the fields returned by the projector.                                                    |
| [`f.schema(fields)`](persistence.md#validate-state-fields) | The validator's parsed output.                                                                |

`f.state` rejects non-plain built-ins (`Date`, `Map`, `Set`, `Error`), arrays, functions, and objects with methods so object spread cannot silently drop prototype behavior. Bound actions and `.pick()` reject non-enumerable own fields before copying a payload. A row whose fields are all optional accepts a bare action call with no argument.

## Carry a single primitive

Use `f.value<T>()` for a single `string`, `number`, `bigint`, `boolean`, or `null`. Bound actions and bare task results take the primitive directly, while stored states and replay events keep `{ _tag, value }` (copying only the own `value` key).

```ts
import * as f from "@local/fsm"

const count = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.value<string>()({
    lookup: f.task({ input: "value", done: "ready", fail: "idle" }),
  }),
  ready: f.value<number>()({}),
})
const lookup: f.TaskOf<typeof count, "lookup"> = async (text) => text.length
const app = f.actor(count, { tasks: { lookup } }).start()
app.at("idle")!.search("Paris") // sends { _tag: "search", value: "Paris" }
console.log((await f.waitFor(app, "ready")).value) // 5
app.stop()
```

`f.value` performs no runtime validation; decode untrusted input at the boundary.

## Narrow a live view

Live views returned by `f.observe(actor)`, [`useMachine`, and `useActor`](frameworks.md) correlate `state`, visit-bound `send` and `actions`, and declared `children` for one visit.

- `view.send` exposes only events valid in the narrowed state. `view.actions` exposes all public events with unavailable ones typed as `?: never`, so UI templates can destructure once and gate buttons on presence.
- `view.is("uploading")`, `view.is("active")` (dot-delimited nested group prefix), or `view.is(player.groups.active)` narrows `state`, `send`, `actions`, and `children` together. Union arguments fall back to a plain `boolean` check without narrowing so the `else` branch stays sound.
- `view.hasChild("approval")` narrows conditional or optional child presence alongside the declaring state without excluding other states in the `else` branch.
- `view.can("cancel")` narrows to rows declaring a public `cancel` action; it checks method presence only, so a guard can still refuse.
- `view.match(arms)` requires one handler per remaining leaf state. Pass `{ otherwise: (rest) => ... }` as the second argument for partial matches; an absent or `undefined` arm falls through to `otherwise`, while a handler returning `undefined` completes the match.
- For plain tagged values (states, events, outputs), use `f.match(value, arms)`.

## Use existing state and event types

Use `f.machine<Contract>()({ initial, states, internal })` when your application owns its tagged unions (or builds them with `f.Cases`, as in [`examples/search.ts`](../examples/search.ts)). `Contract` defines `state`, `event`, and optional `output` and `reason`. On schema-backed rows, `event` supplies input and `state` describes parsed output.

The object form `f.machine({ initial, states, internal })` also supports inferred machines declaring extra `internal` events hidden from `actor.attempt` and `actor.at` while remaining valid in `step`, `attempt`, and replay. Tasks, timers, watches, children, and joins reserve their own private reply tags automatically.

## Derive types from a machine

Pass the machine type for `M` (for example, `f.TaskOf<typeof drafts, "save">`).

| Type                                | Resolves to                                                                                                             |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `f.StateOf<M>`                      | Union of all tagged states.                                                                                             |
| `f.EventOf<M>`                      | Union of events (`f.EventOf<typeof actor>` excludes `internal` events).                                                 |
| `f.ReasonOf<M>`, `f.OutputOf<M>`    | Union of refusal reasons or emitted outputs.                                                                            |
| `f.DataOf<M, K>`                    | Parsed fields, primitive for `f.value`, or `void` for a bare row (group names yield the union of leaves).               |
| `f.InputOf<M, K>`                   | Entry fields before schema transforms (group names select the initial leaf).                                            |
| `f.ViewOf<M, K>`                    | Live view of a leaf or group with `send`, `actions`, and declared children (omit `K` for all leaves).                   |
| `f.ActorOf<M>`, `f.ChildOf<M>`      | Root actor or borrowed child handle with visit-bound `at`, `attempt`, and child handles.                                |
| `f.TasksOf<M>`, `f.TaskOf<M, N>`    | All task bindings or one named service, including batch items and resource releases (`"<name>.release"`).               |
| `f.WatchesOf<M>`, `f.WatchOf<M, N>` | All watch bindings or one named stream runner declared with `f.watch`.                                                  |
| `f.TreeOf<M>`                       | Pure immutable tree position type returned by [`f.position(model)`](composition.md#step-a-child-tree-without-an-actor). |

## Diagnose a missing update

| Result    | Cause                                                                         |
| --------- | ----------------------------------------------------------------------------- |
| `ignored` | The state active at delivery has no handler for the event.                    |
| `refused` | A mapper returned `f.refuse(reason)`.                                         |
| `stale`   | The captured action's visit ended or the child closed; read the handle again. |
| `queued`  | Another transition is running; inspect delivery order with `onStep`.          |

- Nested `actor.attempt` targets the state active when its turn arrives; queued visit-bound actions (`at`, `view.send`, `view.actions`) and activity replies re-check their original owner and drop if that owner ended.
- Synchronous chains exceeding `maxSteps` (default `10_000`) throw `f.FeedbackLoop`.
- Direct mapper errors and `f.ValidationError` throw to the caller before commit. Task rejections route to `fail`. Queued errors, worker errors, and observer errors route to `onError` (or rethrow in a microtask if no reporter is provided or if the reporter itself throws, without blocking remaining subscribers, outputs, or entry work).
