# Composition

`@local/fsm/compose` builds a larger machine from states that share behavior, or from other machines.

| When                                                       | Use                                                             |
| ---------------------------------------------------------- | --------------------------------------------------------------- |
| Several states share events or work                        | [`group`](#share-a-child-across-states), which keeps names flat |
| They also need dotted names, or a way back to the last one | [`nest` and `history`](#nest-states-and-restore-history)        |
| A workflow needs its own current state and events          | [`child`](#return-a-child-result-to-its-parent)                 |
| Several workflows run at once and all must finish          | [`join`](#join-several-children)                                |

## Nest states and restore history

The second call to `nest` declares what every state in the group shares: events here, or tasks, timers, watches, children and joins.

```ts
import * as f from "@local/fsm"
import { history, nest } from "@local/fsm/compose"

const player = f.machine("paused", {
  paused: { play: "active", resume: history("active") },
  active: nest("buffering", {
    buffering: { ready: "playing", timeout: f.after(4000, "failed") },
    playing: { wait: "buffering", seek: "seeking" },
    seeking: { ready: "playing", wait: "buffering" },
  })({ pause: "paused", finish: "ended", error: "failed" }),
  ended: { replay: "active" },
  failed: { retry: "active" },
})

const paused = player.next.play().next.ready().next.pause()
console.log(paused.next.resume().state) // active.playing
console.log(paused.next.play().state) // active.buffering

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
      otherwise: ({ state }) => state, // "ended" | "failed"
    },
  )
}
```

- A state handles an event before its group does, and a refusal stops there.
- A move between two states of a group keeps the group's work and children running, and so does re-entering one. Leaving the group stops them.
- Names are full dotted paths everywhere: in `view.match`, traces, graph edges and snapshots. A target resolves from the state that declares it outward, so write the full path to reach a state in another group.
- `history("active")` restores the last state and its data, and starts its work again. Before the first exit it enters the initial state.
- A machine with history keeps the record as `history` beside `data`. `persist.snapshot(model)` saves and restores it. If you write your own union schema instead, it must validate the optional `history` field ([`tests/hierarchy.test.ts`](../tests/hierarchy.test.ts)).
- Activity names must be unique from a group down to each of its states. A conflict throws when you create the machine.
- Outside a view, `player.groups.active.matches(state)` tests a plain state.
- `nest` works with inferred tables only. In `f.machine<Contract>()`, use [`group`](#share-a-child-across-states).

## Share a child across states

The editor keeps its draft across writing and preview, then discards it on close. Save the [draft machine](timing.md#auto-save-while-the-user-keeps-typing) as `auto-save.ts` beside this snippet.

```ts
import * as f from "@local/fsm"
import { child, group } from "@local/fsm/compose"
import { drafts } from "./auto-save.js"

export const editor = f.machine("writing", {
  open: group(
    { writing: { preview: "preview" }, preview: { resume: "writing" } },
    { draft: child(drafts), close: "closed" },
  ),
  closed: { reopen: "writing" },
})

const screen = f.actor(editor, {
  children: { draft: { tasks: { save: async (current) => console.log(current) } } },
})

const draft = screen.children.draft!
draft.view.send.edit?.({ draft: "Field notes" })
screen.view.send.preview?.()
console.log(screen.children.draft === draft) // true
screen.view.send.close?.()
console.log(screen.children.draft) // undefined
screen.view.send.reopen?.()
console.log(draft.attempt("edit", { draft: "late" })) // { status: "stale" }
screen.stop()
```

Only the parent starts and stops a child. A handle to a closed child still reads its final state, but every send returns `stale` and `can` returns `false`.

`group` takes the rows and what they share. Declare a shared child, join or task there once: repeating the same declaration on separate rows is an error. Handlers, work and activity names follow the same rules as in [`nest`](#nest-states-and-restore-history).

- The states are still named `writing` and `preview`, so wrapping existing rows in a group changes no target, `match` arm or snapshot.
- `open` names the group, not a state. Test it with `view.is(editor.groups.open)`. To make the group itself a destination, or restore its last state, use `nest`.
- Every state and group name must be different across the machine. A duplicate does not compile, and throws when you create the machine. Under `nest`, two groups can each have an `idle`.
- A group can contain other groups of either kind.
- `group` also works in `f.machine<Contract>()`.

## Return a child result to its parent

`done` maps the states that finish the child to destinations in the parent.

```ts
import * as f from "@local/fsm"
import { child } from "@local/fsm/compose"
import { waitFor } from "@local/fsm/workflow"

const price = f.state<number>()
const approval = f.machine("asking", {
  asking: { approve: "approved", reject: "denied" },
  approved: price,
  denied: {},
})

const checkout = f.machine("review", {
  review: {
    approval: child(approval, { done: { approved: "paid", denied: "closed" } }),
    cancel: "closed",
  },
  paid: price,
  closed: { retry: "review" },
})

const order = f.actor(checkout)
const review = order.children.approval!
const approved = waitFor(review, "approved")
review.view.send.approve?.(42)
console.log((await approved).data) // 42
console.log(order.get()) // { state: "paid", data: 42 }
order.stop()
```

The child closes in the same turn it finishes, so register [`waitFor`](workflows.md#observe-a-state-reached-elsewhere) before the send that finishes it. A later wait resolves only for the state the child ended in, and rejects with `Stopped` for any other.

- Each `done` arm takes a state name, `f.to`, `f.stay` or a list of branches. A name stores the child's final data when the destination is `f.state<T>()`, parses it when the destination has a schema, and drops it when the destination is a plain row.
- The child delivers its final outputs before the parent moves, and never starts the work of its final state.
- If the parent refuses the result, the parent stays where it is and the child stays closed.
- To start a child only sometimes, use [`when`](#conditional-and-keyed-children). An optional `done` does not compile, because the parent could not tell which results to expect.

Children start in declaration order. If one starts in a finishing state, the parent handles its result before the next child starts, and a child whose state the parent has left by then never starts.

| What the parent does                            | What happens to the child                                                                                                                                                          |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Re-enter a single owning row                    | Starts a fresh child, even when the row re-enters itself.                                                                                                                          |
| Switch rows inside a shared group               | Keeps the same child. A completed child stays absent until the next group visit.                                                                                                   |
| Lose the last subscriber with `run: "observed"` | Saves child states and partial joins and revokes the handles. Resubscribing creates new handles at the saved states.                                                               |
| Call `stop()`                                   | Closes every child for good. `initial: app.get()` restores the parent only. To restore the tree, use [`persist.tree`](persistence.md#save-a-child-tree-and-resume-a-partial-join). |

Bind services in the shape of the tree: `children: { document: { initial, children: { draft: { tasks } } } }`. `f.actor` requires the services of every child, including those not yet active.

## Join several children

`join` runs a fixed set of children at once and moves on when each has reached the state you name for it.

```ts
import * as f from "@local/fsm"
import { join } from "@local/fsm/compose"

const side = f.machine("open", {
  open: { finish: "closed" },
  closed: f.state<number>(),
})
const socket = f.machine("connected", {
  connected: {
    io: join({ reader: [side, "closed"], writer: [side, "closed"] }, "released"),
    cancel: "cancelled",
  },
  released: f.state<{ reader: number; writer: number }>(),
  cancelled: {},
})

const app = f.actor(socket)
app.children.reader!.view.send.finish?.(3)
console.log(app.children.reader) // undefined
app.children.writer!.view.send.finish?.(5)
console.log(app.get()) // { state: "released", data: { reader: 3, writer: 5 } }
app.stop()
```

The destination receives each member's final data under its name. Bind services under the member names too: `children: { reader: { tasks } }`. Leaving the row or group cancels unfinished members and drops partial results. A join and a task in the same row need different names, because both reply as `<name>.done`.

## Conditional and keyed children

Pass `when` to run a child only while a condition holds, or call `.each` to run one child per key.

```ts
import * as f from "@local/fsm"
import { child } from "@local/fsm/compose"

const upload = f.machine("sending", {
  sending: { finish: "sent" },
  sent: f.state<string>(),
})
const album = f.machine(
  { state: "open", data: { files: ["pier.jpg", "beach.jpg"], urls: [] } },
  {
    open: f.state<{ files: readonly string[]; urls: readonly string[] }>()({
      uploads: child(upload).each("files", {
        done: {
          sent: f.stay(({ files, urls }, { id, value }) => ({
            files: files.filter((file) => file !== id),
            urls: [...urls, value],
          })),
        },
      }),
    }),
  },
)

const app = f.actor(album)
app.children.uploads?.get("beach.jpg")?.view.send.finish?.("/img/2")
console.log(app.get().data) // { files: ["pier.jpg"], urls: ["/img/2"] }
console.log(app.children.uploads?.size) // 1
app.stop()
```

- Keys are distinct strings, finite numbers or bigints. Pass a field name or a function of the data. Handles and views are each a `ReadonlyMap` by key.
- A conditional child is written `child(model, { when: (data) => boolean, done })`. Check `view.hasChild(name)` before you read it.
- One set of `tasks`, `watch`, `onOutput` and `onError` under `children.<name>` serves every key. `initial` can also be a function: of the parent's data, or of the key for keyed children. Without `onError`, a child's failures go to its parent's.

## Follow children without a framework

The [framework hooks](frameworks.md#read-a-child-from-usemachine) update when a child changes. `actor.subscribe` reports the parent only, so outside a framework use `observe(actor)`: `get()` returns the current view, children included, and `subscribe(listener)` also reports each commit in a child.

## Step a child tree without an actor

`position(model)` holds a parent and its children as one immutable value, for tests and for [stateless handlers](persistence.md#persist-to-a-database-on-the-backend).

```ts
import * as f from "@local/fsm"
import { child, position } from "@local/fsm/compose"

const toggle = f.machine("off", { off: { on: "on" }, on: { off: "off" } })
const panel = f.machine("open", {
  open: {
    switch: child(toggle, { done: { on: "enabled" } }),
    close: "closed",
  },
  enabled: {},
  closed: {},
})

const start = position(panel)
console.log(start.children.switch.state) // off
const step = start.advance("switch", (current) => {
  if (!current.is("off")) throw Error("expected off")
  return current.next.on()
})
console.log(step.position.state) // enabled
```

Each accepted step has a new `position` and its `outputs` in delivery order. The earlier position is still usable, so you can explore another branch from it.

- If the child refuses the event, `advance` returns that refusal. If the child finishes and the parent refuses the result, the step is accepted, the child is closed, and the reason is in `step.refusals`.
- Resume a snapshot from [`persist.tree`](persistence.md#save-a-child-tree-and-resume-a-partial-join) with `position(model, { restore })`.
- Advance a keyed child with `position.advance(name, { key, step: (child) => ... })`.
- A child is always present on `position.children` when it runs unconditionally and finishing it leaves the row. Check `position.hasChild(name)` for any other.
- TypeScript infers the exact destination here. When entering a state can finish another child at once, the type covers every parent state: check `step.position.is("enabled")` first.
- Children that keep finishing at startup throw after 10,000 replies.
