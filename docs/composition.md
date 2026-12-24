# Composition

`@understudy-build/fsm/compose` scales a single flat machine to shared state groups, nested sub-states, child machines, and parallel regions. Reach for the simplest option that fits:

| What you need                                                               | Helper                                                 | XState v5 equivalent                 |
| --------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------ |
| Share events or work across states **without changing their names**         | [`group`](#share-a-child-across-states)                | _(flat; no XState equivalent)_       |
| Group states under dotted names (`active.playing`) or restore last substate | [`nest` + `history`](#nest-states-and-restore-history) | Nested `states` + `type: "history"`  |
| Run an independent sub-machine tied to a state or group's lifetime          | [`child`](#return-a-child-result-to-its-parent)        | `invoke` / spawned child machine     |
| Run several child machines at once and advance when **all** reach a state   | [`join`](#join-several-children)                       | Multiple invoked children + counters |
| Run several machines that react to the **same event** in one atomic commit  | [`parallel`](#run-regions-that-share-events)           | `type: "parallel"` regions           |

## Nest states and restore history

`nest(initialSubState, subStates)(sharedEventsAndWork)` works like an XState compound state. Moving between sub-states (`buffering` -> `playing`) keeps the group's shared tasks, timers, and children alive; leaving the group stops them.

```ts
import * as f from "@understudy-build/fsm"
import { history, nest } from "@understudy-build/fsm/compose"

const player = f.machine("paused", {
  paused: {
    play: "active", // enters `active`'s initial sub-state (`active.buffering`)
    resume: history("active"), // returns to whichever `active.*` sub-state was last visited
  },
  // 1st call: initial sub-state + sub-states. 2nd call: events/work shared by all sub-states.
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
  // view.is(machine.groups.active) narrows the view to all sub-states of `active`.
  if (view.is(player.groups.active)) {
    return view.match({
      "active.buffering": () => "Loading",
      "active.playing": () => "Playing",
      "active.seeking": () => "Seeking",
    })
  }
  return view.match({
    paused: () => "Paused",
    otherwise: ({ state }) => state, // "ended" | "failed"
  })
}
```

- **Priority**: a sub-state handles an event before its parent group does; a `f.refuse(...)` stops there instead of bubbling up.
- **Names**: sub-states always have full dotted paths (`"active.playing"`) in `view.match`, snapshots, traces, and `explain`. Inside a group, targets resolve from the declaring state outward, so write the full dotted path to jump into a different group.
- **History**: `history("active")` restores the last sub-state and its `data` (and restarts its tasks). Before the first exit, it enters `active`'s initial sub-state. Snapshots store this in an optional `history` field (`persist.snapshot(player)` handles it automatically; custom union schemas must allow `history`, see [`tests/hierarchy.test.ts`](../tests/hierarchy.test.ts)).
- **Other notes**: activity names must be unique down any path from group to sub-state (conflicts throw on creation). Outside a view, test plain snapshots with `player.groups.active.matches(state)`. `nest` works with inferred machines only; for `f.machine<Contract>()`, use [`group`](#share-a-child-across-states).

## Share a child across states

Unlike XState compound states (which force dotted names), `group(states, shared)` shares events, tasks, or children across states **while keeping their names flat** (`"writing"` and `"preview"`).

Here the editor keeps its auto-save draft child alive while toggling between `writing` and `preview`, and closes it on `close`. Save [the draft machine](timing.md#auto-save-while-the-user-keeps-typing) as `auto-save.ts` next to this file:

```ts
import * as f from "@understudy-build/fsm"
import { child, group } from "@understudy-build/fsm/compose"

import { drafts } from "./auto-save.js"

export const editor = f.machine("writing", {
  // `open` is a group name, not a state name. States remain "writing" and "preview".
  open: group(
    { writing: { preview: "preview" }, preview: { resume: "writing" } },
    { draft: child(drafts), close: "closed" }, // shared by both states
  ),
  closed: { reopen: "writing" },
})

// Provide child tasks under `children.<name>` matching the tree shape.
const screen = f.actor(editor, {
  children: { draft: { tasks: { save: async (current) => console.log(current) } } },
})

const draft = screen.children.draft!
draft.view.send.edit?.({ draft: "Field notes" })

// Switching between `writing` and `preview` stays inside `open` -> same child stays alive.
screen.view.send.preview?.()
console.log(screen.children.draft === draft) // true

// Leaving `open` closes the child and revokes its handle.
screen.view.send.close?.()
console.log(screen.children.draft) // undefined

screen.view.send.reopen?.()
// Old child handle still reads its last state, but every send returns "stale".
console.log(draft.attempt("edit", { draft: "late" })) // { status: "stale" }
screen.stop()
```

Only the parent controls a child's lifetime (child handles have no `stop()`). Declare a shared child, join, or task once inside `group` — repeating the same declaration on separate states is an error.

- Wrapping existing flat states in a `group` changes no target names, `view.match` keys, or saved snapshots.
- Test group membership with `view.is(editor.groups.open)`. You cannot transition to `"open"` directly — use `nest` if you need a named entry target or `history`.
- State and flat group names share one namespace (duplicates fail to compile and throw on creation). Groups can nest inside either `group` or `nest`, and `group` also works in `f.machine<Contract>()`.

## Return a child result to its parent

Pass `done` to `child(machine, { done })` to map specific child states to parent transitions (like XState's `invoke` + `onDone`, except any child state can finish the child — no special `type: "final"` flag needed on the child machine):

```ts
import * as f from "@understudy-build/fsm"
import { child } from "@understudy-build/fsm/compose"
import { waitFor } from "@understudy-build/fsm/workflow"

const approval = f.machine("asking", {
  asking: { approve: "approved", reject: "denied" },
  approved: f.data<number>, // TypeScript infers approve(amount: number).
  denied: {},
})

const checkout = f.machine("review", {
  review: {
    approval: child(approval, { done: { approved: "paid", denied: "closed" } }),
    cancel: "closed",
  },
  paid: {}, // TypeScript infers number from the child’s approved state.
  closed: { retry: "review" },
})

const order = f.actor(checkout)
const review = order.children.approval!
// Register waitFor BEFORE the send that closes the child.
const approved = waitFor(review, "approved")
review.view.send.approve?.(42)
console.log((await approved).data) // 42
console.log(order.get()) // { state: "paid", data: 42 }
order.stop()
```

- Use `f.schema(validator)` on the parent state to parse a child's result or `f.discard` to ignore it.
- When the parent also holds data, a mapper receives both values. Use `f.to("summary", (parent, amount) => ({ ...parent, amount }))` to combine them or `f.to("summary", data => data)` to keep just the parent's data. Each arm also accepts `f.stay` or an array of branches.
- When a child finishes, it delivers its own final outputs before the parent transitions, and skips starting any tasks on its finishing state. If the parent refuses the result, the parent stays put and the child remains closed.
- Children start in declaration order. If one starts already in a finishing state, the parent handles it before starting the next child.
- Provide child services matching the tree shape (`children: { document: { initial, children: { draft: { tasks } } } }`). `f.actor` requires services for every declared child, even those not yet active.

| Parent event                                 | Effect on child                                                                                                                                                                     |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Re-enters a single owning state              | Starts a fresh child (even on `f.to("same")`).                                                                                                                                      |
| Moves between states inside a shared `group` | Keeps the same child alive. A child that already completed stays closed until the group is re-entered.                                                                              |
| Loses last subscriber with `run: "observed"` | Saves child states and partial joins and revokes handles; resubscribing creates fresh handles at the saved states.                                                                  |
| Calls `stop()`                               | Closes every child permanently. `initial: app.get()` restores only the parent — use [`persist.tree`](persistence.md#save-a-child-tree-and-resume-a-partial-join) for the full tree. |

## Join several children

`join` runs a fixed set of child machines concurrently and transitions the parent once **every** member reaches its named target state, collecting all results under their member names:

```ts
import * as f from "@understudy-build/fsm"
import { join } from "@understudy-build/fsm/compose"

const side = f.machine("open", {
  open: { finish: "closed" },
  closed: f.data<number>,
})

const socket = f.machine("connected", {
  connected: {
    io: join({ reader: [side, "closed"], writer: [side, "closed"] }, "released"),
    cancel: "cancelled",
  },
  // TypeScript infers { readonly reader: number; readonly writer: number } from the join.
  released: {},
  cancelled: {},
})

const app = f.actor(socket)
app.children.reader?.view.send.finish?.(3)
console.log(app.children.reader) // undefined, closed once it reaches its target state
app.children.writer?.view.send.finish?.(5)
console.log(app.get()) // { state: "released", data: { reader: 3, writer: 5 } }
app.stop()
```

Bind child services under the member names (`children: { reader: { tasks } }`). Leaving the state or group cancels unfinished members and discards partial results. Give a `join` and a `task` in the same state distinct names (both reserve `<name>.done` internally).

## Run regions that share events

`parallel` is the equivalent of XState's `type: "parallel"` state: several independent machines stay active inside one state, an event reaches **every** region that handles it, and all regions commit together in a single step.

Choose `parallel` only when two workflows genuinely share events and must move atomically:

| Your two workflows                                                   | Use                                                                                                           |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Never run at the same time                                           | Separate states (in a [`group`](#share-a-child-across-states) if they share events)                           |
| One runs only while the other is in certain states                   | A [`child`](#share-a-child-across-states) on a group of those states (see [`video.ts`](../examples/video.ts)) |
| Run together and do not share events                                 | Separate `child` declarations, or [`join`](#join-several-children) if all must finish                         |
| Both react to the same event and must never be observed half-updated | `parallel`                                                                                                    |

Here `playback` and `controls` both react to `play`, `pause`, and `seek` in one commit:

```ts
import * as f from "@understudy-build/fsm"
import { parallel } from "@understudy-build/fsm/compose"

type Clip = { at: number }
const clip = f.data<Clip>
const keep = (current: Clip) => current
const seek = f.stay((_: Clip, at: number) => ({ at }))
const show = f.to("visible")

const playback = f.machine(
  { state: "paused", data: { at: 0 } },
  {
    paused: f.on(clip, { play: f.to("playing", keep), seek }),
    playing: f.on(clip, { pause: f.to("paused", keep), stall: f.to("buffering", keep), seek }),
    buffering: f.on(clip, { pause: f.to("paused", keep), ready: f.to("playing", keep), seek }),
  },
)

const controls = f.machine("pinned", {
  pinned: { play: "visible" },
  visible: { move: show, seek: show, pause: "pinned", hide: f.after(3_000, "hidden") },
  hidden: { move: "visible", seek: "visible", pause: "pinned" },
})

const player = f.machine("on", { on: parallel({ playback, controls }) })

const app = f.actor(player)
app.subscribe(({ data }) => console.log(data.playback.state, data.controls.state))

app.view.send.play() // playing visible
app.view.send.stall() // buffering visible, controls did not move so its 3s hide timer keeps running
app.view.send.seek(42) // buffering visible, playback stays while controls re-enters visible with a fresh 3s timer

// Target a region's own view when you want visit-scoping tied only to that region.
const { children } = app.view
if (children.playback.is("buffering")) children.playback.send.ready() // playing visible
app.stop()
```

To leave a `parallel` state once every region reaches a condition, add a [`when`](workflows.md#skip-a-state-that-has-nothing-to-do) rule on the parent state (unlike `join`, regions do not close on their own):

```ts
import * as f from "@understudy-build/fsm"
import { parallel } from "@understudy-build/fsm/compose"
import { when } from "@understudy-build/fsm/workflow"

const reader = f.machine("open", { open: { end: "closed", drop: "closed" }, closed: {} })
const writer = f.machine("open", { open: { finish: "closed", drop: "closed" }, closed: {} })

const socket = f.machine("connected", {
  // Call parallel({...})({...}) to attach state-level rules, events, or children alongside regions.
  connected: parallel({ reader, writer })({
    closed: when(
      ({ reader, writer }) => reader.state === "closed" && writer.state === "closed",
      "released",
    ),
  }),
  // A mapper entering a parallel state can override starting states for selected regions.
  released: { half: f.to("connected", () => ({ reader: "closed" as const })) },
})

const app = f.actor(socket)
app.view.send.end?.()
console.log(app.get().state) // connected
app.view.send.finish?.()
console.log(app.get().state) // released
app.view.send.half?.()
console.log(app.get().data) // { reader: { state: "closed" }, writer: { state: "open" } }
app.stop()
```

### How parallel regions behave

- **Atomic commits**: regions evaluate an event in declaration order from their pre-event state. The actor checks each affected region’s work conditions and keys once before commit. Uninvolved regions keep their running timers and tasks. If any region refuses or throws, **no** region moves. Subscribers fire once per commit, and outputs fire in declaration order via the actor's `onOutput`.
- **Shared event payloads**: regions handling the same event name must agree on its payload type (a region that takes no payload can share an event with one that does).
- **Reading and sending**: state `data` is `{ [region]: snapshot }` (`data.playback.state`). Region views and handles live at `view.children.<name>` and `app.children.<name>` (`useActor(app.children.playback)` re-renders for that region alone). `view.send.play()` stays valid across region moves; `view.children.playback.send.play()` goes stale when `playback` moves (not when a sibling moves). Both reach every region.
- **Tasks and types**: await a region's task via its own send (`view.children.upload.send.start().tasks.save`). Bind services under `children: { playback: { tasks } }`. Type a region prop as `f.ViewOf<typeof player>["children"]["controls"]`.
- **Isolation**: regions cannot read sibling data — pass shared values in the event payload, or hold them in a dedicated region. On `f.stay`, replacing a region's snapshot restarts that region while passing its snapshot through keeps it running.
- **Combining helpers**: regions can use `group`, `nest`, `history`, `when`, and nested `parallel`. A region cannot own a `child` or `join` directly — declare the child on the parent `parallel(...)({...})` state with a `when` guard (`chat: child(chat, { when: ({ playback }) => playback.state === "playing" })`). Region and child names must be unique across the machine. `when` rules cannot `emit` while entering the state. [`persist.snapshot`](persistence.md#save-and-restore-a-snapshot) persists regions automatically, and [`simulate`/`explore`](testing.md#explore-a-child-tree) address them under `children`.

## Conditional and keyed children

Pass `when: (data) => boolean` to start a child only while a condition holds, or call `.each(...)` to maintain one child machine per key in a collection (such as one upload actor per file):

```ts
import * as f from "@understudy-build/fsm"
import { child } from "@understudy-build/fsm/compose"

const upload = f.machine("sending", {
  sending: { finish: "sent" },
  sent: f.data<string>,
})

const album = f.machine(
  { state: "open", data: { files: ["pier.jpg", "beach.jpg"], urls: [] } },
  {
    open: f.on(f.data<{ files: readonly string[]; urls: readonly string[] }>, {
      // Maintains one `upload` child per item in `data.files`.
      // `done` receives `{ id, value }` when any keyed child finishes.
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
// Keyed child handles and views are ReadonlyMaps keyed by ID.
app.children.uploads?.get("beach.jpg")?.view.send.finish?.("/img/2")
console.log(app.get().data) // { files: ["pier.jpg"], urls: ["/img/2"] }
console.log(app.children.uploads?.size) // 1
app.stop()
```

- Keys must be distinct `string`, finite `number`, or `bigint` values (pass a field name or a selector function of state data).
- For a conditional child (`child(model, { when: (data) => boolean, done })`), narrow with `view.hasChild(name)` before reading `view.children.<name>`.
- One config block under `children.<name>` (`tasks`, `watch`, `onOutput`, `onError`) serves every key; `initial` can also be a function of parent data (or of the key for `.each`). Child errors without a child `onError` bubble to the parent's `onError`.

## Follow children without a framework

[Framework hooks](frameworks.md#read-a-child-from-usemachine) automatically re-render when any child changes. Plain `actor.subscribe` fires only on parent transitions, so outside a framework wrap the actor with `observe(actor)`: `get()` returns the full live view (children included), and `subscribe(listener)` notifies on child commits too.

## Step a child tree without an actor

`position(model)` is the pure, immutable equivalent of `machine.step` for machines with children — useful for unit tests and [stateless database handlers](persistence.md#persist-to-a-database-on-the-backend):

```ts
import * as f from "@understudy-build/fsm"
import { child, position } from "@understudy-build/fsm/compose"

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

// Advance a child immutably; when the child finishes, the parent transition runs automatically.
const step = start.advance("switch", (current) => {
  if (!current.is("off")) throw Error("expected off")
  return current.next.on()
})
console.log(step.position.state) // enabled
```

Every accepted step returns a new `position` and ordered `outputs` without mutating earlier positions, so you can branch from the same `start` state in tests.

- If the child refuses the event, `advance` returns that refusal. If the child finishes and the parent refuses the completion, the step still commits with the child closed and lists the refusal reasons in `step.refusals`.
- Restore a [`persist.tree`](persistence.md#save-a-child-tree-and-resume-a-partial-join) snapshot with `position(model, { restore })`. Advance a keyed child with `position.advance(name, { key, step: (child) => ... })`.
- Check `position.hasChild(name)` for conditional or optional children. When entering a state can immediately finish a child, TypeScript widens `step.position` to all parent states — narrow with `step.position.is(...)`.
- Children that endlessly finish on startup throw after 10,000 replies.
