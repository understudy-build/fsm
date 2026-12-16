# Composition

Share transitions and work across sibling states with `f.nest` or `f.group`, or run independent workflows as children with `f.child`, `f.join`, and `f.slot`.

## Nest states and restore history

Use `f.nest(initial, states)(common)` to share events, tasks, timers, children, or joins across nested states, and `f.history(group)` to return to the last exited leaf ([`examples/player.ts`](../examples/player.ts)).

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
- Runtime tags, replay traces, `view.match` arms, graph edges, and snapshots all use full dotted leaf paths. Use `player.groups.active.matches(state)` for plain states or `view.is(player.groups.active)` for live views.
- `f.history("active")` restores the last exited leaf and its stored fields (falling back to the initial leaf before the first exit) with fresh work. When persisting history-enabled machines, validate the optional `_history` record in the snapshot schema ([`tests/hierarchy.test.ts`](../tests/hierarchy.test.ts)).

## Share a child across states

Declare `f.child` on a row or shared flat `f.group` so its lifetime matches the parent's phase ([`examples/editor.ts`](../examples/editor.ts)).

```ts
import * as f from "@local/fsm"
import { drafts } from "./auto-save.js"

const open = f.group(
  { writing: { preview: "preview" }, preview: { resume: "writing" } },
  { draft: f.child(drafts), close: "closed" },
)
const editor = f.machine("writing", {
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
screen.send("preview")
console.log(screen.children.draft === draft) // true
screen.send("close")
console.log(screen.children.draft) // undefined
screen.send("reopen")
console.log(draft.send({ _tag: "edit", draft: "late" })) // { _tag: "stale" }
screen.stop()
```

Children inherit the parent's clock, and only the parent controls startup and shutdown. Closing a child leaves `get()` readable at its final state, makes `at(tag)` return `undefined` and `can(event)` return `false`, and turns `send` and captured actions into `{ _tag: "stale" }`.

## Return a child result to its parent

Map terminal child states to parent destinations with `done` ([`examples/checkout.ts`](../examples/checkout.ts)). Register `f.waitFor` before triggering completion because the child closes in the same turn.

```ts
import * as f from "@local/fsm"

const price = f.state(({ amount }: { amount: number }) => ({ amount }))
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
const approved = f.waitFor(review, "approved")
review.at("asking")!.approve({ amount: 42 })
console.log((await approved).amount) // 42
console.log(order.get()) // { amount: 42, _tag: "paid" }
order.stop()
```

On completion, the child delivers its final outputs, closes before starting work for that terminal state, and queues `approval.done.approved` for the parent. Unmatched or subsequent waits on the closed handle reject with `f.Stopped`. Use a projector or `f.schema` on the parent destination to retain child fields (plain rows discard them).

| Parent action                                | Child effect                                                                                                   |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Re-enter a single owning row                 | Starts a fresh child, including on self-entry.                                                                 |
| Switch rows inside a shared group            | Keeps the same child. A completed child stays absent until the next group visit.                               |
| Remove the last subscriber without `start()` | Revokes handles and saves child states and partial joins; resubscribing creates fresh handles at those points. |
| Call `stop()`                                | Discards saved child positions; restarting creates fresh children at the parent's last state.                  |

Nest service bindings to match the child tree (`children: { document: { children: { draft: { tasks } } } }`). Actor creation checks child names and required services even for inactive rows.

## Join several children

Use `f.join` to run a fixed set of children concurrently and transition once every member reaches its target state ([`examples/socket.ts`](../examples/socket.ts)).

```ts
import * as f from "@local/fsm"

const side = f.machine("open", {
  open: { finish: "closed" },
  closed: f.state(({ bytes }: { bytes: number }) => ({ bytes }))({}),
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
app.children.reader!.send({ _tag: "finish", bytes: 3 })
console.log(app.children.reader) // undefined
app.children.writer!.send({ _tag: "finish", bytes: 5 })
console.log(app.get()) // { _tag: "released" }
app.stop()
```

The final member queues one private `io.done` reply carrying the final tagged states keyed by member name (`{ reader, writer }`). Join names cannot collide with task names (both reserve `<name>.done`). Bind services under each member name (`reader`, `writer`). Leaving the owning row or group cancels unfinished members and drops partial results.

## Install a manual child slot

Use `f.slot(model, { as, initial, tasks, done })` when a child needs dynamic initial state, a per-key lifetime, or completion mapped to a parent event rather than a destination row ([`tests/child.test.ts`](../tests/child.test.ts)). Look up active handles with `slot.get(parent)` or `slot.get(parent, id)`.

| Installation                                                          | Lifetime                               | View access               |
| --------------------------------------------------------------------- | -------------------------------------- | ------------------------- |
| `work: f.on({ writing: save })`                                       | One visit to `writing`                 | `children.draft`          |
| `watch: f.across([{ from: open.tags, run: save }])`                   | Across `writing` and `preview`         | `children.draft`          |
| `each: f.keyed({ keys: s => s.games, run: game })` with `as: "games"` | One child per continuously present key | `children.games?.get(id)` |

Give concurrent slots distinct `as` names; omit `as` for background slots that only report a result.
