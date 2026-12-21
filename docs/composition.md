# Composition

Use `f.group` or `f.nest` when several states share work. Choose `f.group` for flat state names and `f.nest` for dotted paths and history. Use `f.child` when a workflow needs its own current state and actions.

## Nest states and restore history

Use `f.nest(initial, states)(common)` to share events, tasks, timers, watches, children, or joins across nested states, and `f.history(group)` to return to the last exited leaf ([`examples/player.ts`](../examples/player.ts)).

```ts
import * as f from "@local/fsm"

const player = f.machine("paused", {
  paused: { play: "active", resume: f.history("active") },
  active: f.nest("buffering", {
    buffering: { ready: "playing", timeout: f.after(4000, "failed") },
    playing: { wait: "buffering", seek: "seeking" },
    seeking: { ready: "playing", wait: "buffering" },
  })({ pause: "paused", finish: "ended", error: "failed" }),
  ended: { replay: "active" },
  failed: { retry: "active" },
})

const paused = player.next.play().next.ready().next.pause()
console.log(paused.next.resume().state._tag) // active.playing
console.log(paused.next.play().state._tag) // active.buffering

export function describe(view: f.ViewOf<typeof player>) {
  if (view.is(player.groups.active)) {
    return view.match({
      "active.buffering": () => "Loading",
      "active.playing": () => "Playing",
      "active.seeking": () => "Seeking",
    })
  }
  return view.match(
    { paused: () => "Paused" },
    {
      otherwise: ({ state }) => state._tag, // "ended" | "failed"
    },
  )
}
```

- Nested groups require inferred tables (`f.machine(initial, rows)`). Targets resolve from the declaring scope outward; use full dotted paths to target a leaf in another group.
- Leaves handle events before parents, and refusals stop propagation. Activity names must be unique along any ancestor-to-leaf path (conflicts throw at construction).
- Sibling transitions keep parent work and children alive (restarting parent tasks only when their restart key changes) and stop them on group exit.
- Runtime tags, replay traces, `view.match` arms, graph edges, and snapshots all use full dotted leaf paths. Use `player.groups.active.matches(state)` for plain states or `view.is("active")` / `view.is(player.groups.active)` for live views. A union argument produces a boolean without narrowing.
- `f.history("active")` restores the last exited leaf and its stored fields (falling back to the initial leaf before the first exit) with fresh work. Recorded history lives in a non-enumerable read-only `_history` property so it never leaks into user fields; `persist.snapshot(model)` validates and restores `_history` automatically, while standalone union schemas must validate the optional `_history` record ([`tests/hierarchy.test.ts`](../tests/hierarchy.test.ts)).

## Share a child across states

The editor keeps its draft across writing and preview, then discards it on close. Save the [draft machine](timing.md#auto-save-while-the-user-keeps-typing) as `auto-save.ts` beside this snippet.

```ts
import * as f from "@local/fsm"
import { drafts } from "./auto-save.js"

const open = f.group(
  { writing: { preview: "preview" }, preview: { resume: "writing" } },
  { draft: f.child(drafts), close: "closed" },
)
export const editor = f.machine("writing", {
  ...open.states,
  closed: { reopen: "writing" },
})

const screen = f
  .actor(editor, {
    children: { draft: { tasks: { save: async ({ current }) => console.log(current) } } },
  })
  .start()

const draft = screen.children.draft!
draft.at("idle")!.edit({ draft: "Field notes" })
screen.at("writing")!.preview()
console.log(screen.children.draft === draft) // true
screen.at("preview")!.close()
console.log(screen.children.draft) // undefined
screen.at("closed")!.reopen()
console.log(draft.attempt({ _tag: "edit", draft: "late" })) // { _tag: "stale" }
screen.stop()
```

Children inherit the parent's clock, and only the parent controls startup and shutdown. Closing a child leaves `get()` readable at its final state, makes `at(tag)` return `undefined` and `can(event)` return `false`, and turns `attempt` and captured actions into `{ _tag: "stale" }`.

## Return a child result to its parent

Map terminal child states to parent destinations with `done` ([`examples/checkout.ts`](../examples/checkout.ts)). Register [`waitFor`](workflows.md#observe-a-state-reached-elsewhere) before triggering completion because the child closes in the same turn.

```ts
import { waitFor } from "@local/fsm/wait"
import * as f from "@local/fsm"

const price = f.state<{ amount: number }>()
const approval = f.machine("asking", {
  asking: { approve: "approved", reject: "denied" },
  approved: price({}),
  denied: {},
})

const checkout = f.machine("review", {
  review: {
    approval: f.child(approval, { done: { approved: "paid", denied: "closed" } }),
    cancel: "closed",
  },
  paid: price({}),
  closed: { retry: "review" },
})

const order = f.actor(checkout).start()
const review = order.children.approval!
const approved = waitFor(review, "approved")
review.at("asking")!.approve({ amount: 42 })
console.log((await approved).amount) // 42
console.log(order.get()) // { amount: 42, _tag: "paid" }
order.stop()
```

On completion, the child delivers its final outputs, closes before starting work for that terminal state, and queues `approval.done.approved` for the parent. Unmatched or subsequent waits on the closed handle reject with `Stopped`. Each `done` arm accepts a bare target tag or a full choice (`f.to`, `f.stay`, or branch array). A direct exit into `f.state<T>()` copies the child’s final fields. A schema parses those fields and a plain row discards them. Use `f.to` to select a subset.

If a `done` mapper returns `f.refuse(reason)`, the parent stays in its current state. The child stays closed, and its final outputs have already been delivered.

Declare the same exit names in every variant of the child options, or omit `done` entirely. Use `when` to decide whether to start the child. An optional `done` map would leave the parent unable to tell which replies exist.

Each child name belongs to one row or group. To keep a child or join across rows, declare it once in the common table of `f.group` or `f.nest`. Reusing the same declaration under the same name on separate rows is an error.

Children start in declaration order. Keyed children start in the order of the first occurrence of each key. If a child starts in an exit state, the parent processes its reply before starting the next sibling. A sibling that loses its place at that point never starts or emits outputs. On exit, the actor revokes all departing handles and work channels, including descendants, before it runs any cleanup.

| Parent action                                | Child effect                                                                                                   |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Re-enter a single owning row                 | Starts a fresh child, including on self-entry.                                                                 |
| Switch rows inside a shared group            | Keeps the same child. A completed child stays absent until the next group visit.                               |
| Remove the last subscriber without `start()` | Revokes handles and saves child states and partial joins; resubscribing creates fresh handles at those points. |
| Call `stop()`                                | Discards saved child positions; restarting creates fresh children at the parent's last state.                  |

Nest service bindings and optional `initial` overrides to match the child tree (`children: { document: { initial, children: { draft: { tasks } } } }`). Actor creation checks child names and required services even for inactive rows.

## Join several children

Use `f.join` to run a fixed set of children concurrently and transition once every member reaches its target state ([`examples/socket.ts`](../examples/socket.ts)).

```ts
import * as f from "@local/fsm"

const side = f.machine("open", {
  open: { finish: "closed" },
  closed: f.state<{ bytes: number }>()({}),
})
const socket = f.machine("connected", {
  connected: {
    io: f.join({ reader: [side, "closed"], writer: [side, "closed"] }, "released"),
    cancel: "cancelled",
  },
  released: {},
  cancelled: {},
})

const app = f.actor(socket).start()
app.children.reader!.at("open")!.finish({ bytes: 3 })
console.log(app.children.reader) // undefined
app.children.writer!.at("open")!.finish({ bytes: 5 })
console.log(app.get()) // { _tag: "released" }
app.stop()
```

The final member queues one private `io.done` reply carrying the final tagged states keyed by member name (`{ reader, writer }`). Join names cannot collide with task names (both reserve `<name>.done`). Bind services under each member name (`reader`, `writer`). Leaving the owning row or group cancels unfinished members and drops partial results.

## Conditional and keyed children

Pass `when: (state) => boolean` to `f.child(model, { when, done })` to mount a child only while a condition holds, or call `.each(keys, { when?, done? })` on an unconfigured `f.child(model)` to run one child per distinct `string`, finite `number`, or `bigint` key. Both live inside the machine table so `persist.tree`, `simulate`, `explore`, and `f.position` cover them directly.

- Conditional children narrow soundly with `view.hasChild(name)` without excluding declaring states in the `else` branch.
- Keyed children appear as `ReadonlyMap<Key, ChildRef>` on `actor.children.<name>` and `ReadonlyMap<Key, View>` on live views; `done` mappers and data-bearing destinations receive `{ id, value }` (where `value` is the child's exit state).
- Static child bindings (`tasks`, `watch`, `onOutput`, `onError`, `children`) are configured under `children.<name>`, while `initial` also accepts a function `(parentState) => initial` (or `(id) => initial` for keyed children; see [`tests/child.test.ts`](../tests/child.test.ts)).

## Step a child tree without an actor

Use `f.position(model)` to step a parent and its declared children without starting an actor. Pass `f.position(model, { restore })` to resume a snapshot produced by [`persist.tree`](persistence.md#save-a-child-tree-and-resume-a-partial-join). Each accepted step returns a new position and the outputs in delivery order. You can reuse the original position to explore another branch.

If a child refuses its own action, `advance` returns the refusal. If the child finishes and its parent refuses the completion, `advance` returns an accepted step with the child closed. The step's `refusals` array lists the typed reasons for refused completions in order, including any from children that finish during startup.

```ts
import * as f from "@local/fsm"

const toggle = f.machine("off", { off: { on: "on" }, on: { off: "off" } })
const panel = f.machine("open", {
  open: {
    switch: f.child(toggle, { done: { on: "enabled" } }),
    close: "closed",
  },
  enabled: {},
  closed: {},
})

const start = f.position(panel)
console.log(start.children.switch.state._tag) // off
const step = start.advance("switch", (child) => {
  if (!child.is("off")) throw Error("expected off")
  return child.next.on()
})
console.log(step.position.state._tag) // enabled
```

The direct exit above infers `"enabled"`. If entering a row can immediately complete a child and trigger more transitions, the position type includes all parent states. Check `step.position.is("enabled")` before using that row's actions. A startup loop stops after 10,000 child replies per position.

Unconditional children whose exits leave the owning row or group are required on `position.children`. Use `position.hasChild(name)` to narrow conditional children, join members, and children that can finish in place. Advance a keyed child with `position.advance(name, { key, step: (child) => ... })`. A position exposes an empty map when no members remain. An actor exposes handles only while members are live.
