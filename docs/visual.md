# See, try and edit a machine

`@understudy-build/fsm/visual` draws a live diagram over your app. Inspect an actor, simulate events on a copy or edit the TypeScript machine from the diagram.

![The inspector shows Lyon loading. History shows that the actor dropped the cancel action from the earlier Paris search.](images/inspector.png)

In the [search example](../README.md#async-tasks-and-cancellation), both requests enter `loading`. Select `cancel` in **History** to see why the old button couldn’t cancel Lyon.

Add one line to your app's entry file (works with any framework or none):

```js
if (import.meta.env.DEV) import("@understudy-build/fsm/visual").then(({ inspect }) => inspect())
```

Vite, SvelteKit, Nuxt, and Astro define `import.meta.env.DEV`; with other bundlers check `process.env.NODE_ENV !== "production"`. Production builds tree-shake the module out completely.

The panel has three modes: **Inspect** (live app), **Simulate** (try events on a copy), and **Edit** (modify TypeScript source).

## Find out why nothing happened

Use your app until something misbehaves. **Details** (bottom right) explains the last step in the plain English of [`explain`](inspection.md) — which guard returned `false`, which state accepts an ignored event, or why a timer/task did not start.

- **What can happen next** lists valid events, pending task replies, and child events. Click one to preview what it would do without sending it.
- **History** lists every step (including ignored clicks). Click any step, or press `‹`, to inspect the diagram and data at that moment without disturbing the live app; press **Live** to return.
- **Actors** lists every active machine by filename, with children nested underneath. Hover a duplicate actor's tooltip to see the exact file and line that created it.

## Try events on a copy

Switch to **Simulate** to test hypothetical sequences starting from whichever History step is selected:

- Real tasks do not run; click `save.done` or `save.fail` to settle them manually.
- The clock pauses; click a timer to fire it (firing any earlier due timers first).
- Transition functions, guards, and `when` rules do run for real — keep them pure.
- Events default to the last payload they carried; press **+ data** to enter custom JSON.
- Step back and send a different event to branch the timeline (switch branches from the menu next to History).
- **Reset** returns to the panel's earliest recorded step (in Inspect mode it opens a simulation from there, since only your app can reset its live actor).

## Edit the source

Because the browser cannot write to disk, start the local companion CLI in your project directory, then switch the panel to **Edit**:

```sh
npx fsm-visual
```

Requires TypeScript 5.9 or later in your project.

1. **Pick** a state or event on the diagram (the active state is pre-selected).
2. **Change** it on the left — the diagram updates live without touching disk yet.
3. **Save** on the right, where every pending edit appears in plain words with the affected source lines (**Undo** reverts the last edit).

| Edit                    | Action in panel                                                       | Source change                                                     |
| ----------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Retarget an event       | Drag its arrow onto another state, or change **Leads to**             | Updates only the target state name                                |
| Add an event            | Select source state -> fill in **Add an event**                       | Inserts a new property in that state                              |
| Add a state             | Add an event targeting **A new state…** (every state needs a path in) | Inserts the event and a new empty state                           |
| Rename a state          | Select state -> edit **Name**                                         | Renames the key and every reference inside the machine            |
| Delete a state or event | Select it -> press **Delete**                                         | Removes the state or event (for a reply, removes the parent work) |

Your TypeScript file remains the single source of truth: edits patch only the targeted characters, preserving comments, types, functions, and formatting. If the file changed on disk since you started editing, **Save** shows the updated diff instead of overwriting.

After every edit, your project's TypeScript compiler typechecks the change and annotates any resulting errors right on the diagram with links to the source line. You can save even with remaining TypeScript errors (for example, before writing a new transition function). Running actors keep the old machine until the page reloads (most dev servers auto-reload on save; otherwise click **Reload page**).

## Read the diagram

Each card is a state. Labeled arrows show transitions to other states; lines inside a card show in-state events and async work:

| Mark | Meaning                                                                 |
| ---- | ----------------------------------------------------------------------- |
| `·`  | `f.stay` — updates data in place without leaving the state.             |
| `↺`  | `f.to(same)` — re-enters the same state and restarts its work.          |
| `↻`  | `f.task` (or `batch` / `resource`).                                     |
| `◷`  | Timer (`f.after`, `deadline`, or `debounce`); active state counts down. |
| `≈`  | `watch` stream/subscription.                                            |
| `◫`  | `child` machine (also appears under **Actors**).                        |
| `▥`  | `parallel` region (has its own diagram).                                |
| `ƒ`  | `when` automatic transition checked after every step.                   |
| `!`  | TypeScript error or missing target state.                               |

Events shared by a `group` or `nest` appear in one card labeled `any of <group>`.

| Shortcut                      | Action                                           |
| ----------------------------- | ------------------------------------------------ |
| Arrow keys in diagram         | Navigate between states and events               |
| `Enter` / `Escape`            | Select an event (or send it in Simulate) / clear |
| Arrow keys in History         | Step backward and forward through past steps     |
| `↑` / `↓` on the panel's edge | Resize the panel                                 |

## Open a recording

Load any JSON session created with [`record`](inspection.md#turn-a-bug-report-into-a-test) via **Recording -> Open recording**, or programmatically:

```ts
import * as f from "@understudy-build/fsm"
import { record } from "@understudy-build/fsm/inspect"
import { inspect } from "@understudy-build/fsm/visual"

const door = f.machine("shut", { shut: { open: "open" }, open: { shut: "shut" } })
const app = f.actor(door)
app.attempt("shut")
app.attempt("open")
const report = JSON.stringify(record(app))

// Replays the recording on a virtual clock without running real services.
inspect(door, { recording: JSON.parse(report) })
```

If your machine has changed since the recording was taken, the panel highlights the first step that diverges. You can switch to **Simulate** from any step to test alternatives.

**Save recording** downloads the active actor's steps as JSON (nothing is ever uploaded; the panel stores only its height and last edited actor name in browser storage). On screen, fields whose names look sensitive (`password`, `token`, `cardNumber`) are masked until clicked, though downloaded recordings include raw data.

## Open one actor from code

Pass any actor, child, or `useMachine` view directly to `inspect(...)` to focus on one machine:

```ts
import * as f from "@understudy-build/fsm"
import { inspect } from "@understudy-build/fsm/visual"

const door = f.machine("shut", { shut: { open: "open" }, open: { shut: "shut" } })
const app = f.actor(door)
const inspector = inspect(app)
app.attempt("open")
inspector.close()
```

In production builds (which strip machine tables and history), `inspect(app)` still logs live steps and data from the moment it is called, without drawing a diagram.

## What stays read only

`fsm-visual` verifies that every source patch matches the running machine; anything it cannot edit safely stays read-only with a reason and source link:

- Computed targets (e.g. `f.to(nextVar, ...)` or helper function calls)
- States or events coming from object spreads, another file, or a shared constant
- `f.stay` events (cannot change destination, though you can delete them)
- Renaming or deleting a group, or its first shared event
- States of an explicit `f.machine<Contract>()` (its type also lists them)
- Deleting the initial state of a machine or group
- Shared events of `parallel` regions (edit them in the region's own machine)

Dynamically generated machines (e.g. built in a loop) cannot be edited on disk, though the inspector still draws them.

## Who can reach the tool

`fsm-visual` binds strictly to `127.0.0.1`, accepts requests only from `localhost` / `127.0.0.1` pages, never accepts arbitrary file paths from the browser, and refuses symlinks pointing outside the project directory. Stop the CLI when you are done editing.

| Option                           | Command                                                           |
| -------------------------------- | ----------------------------------------------------------------- |
| Scope to one package             | `npx fsm-visual packages/app`                                     |
| Change port (default `4700`)     | `npx fsm-visual --port 4800`, with `inspect(app, { port: 4800 })` |
| Open source links in another IDE | `npx fsm-visual --editor "idea://open?file={file}&line={line}"`   |

If the panel says "Start the editor" even while `fsm-visual` is running, verify the app is served from `localhost`, CSP `connect-src` allows `http://127.0.0.1:4700`, and you are not on `https://` in Safari (which blocks local `http://` requests).

## What it costs

The panel is 43 kB gzipped (bundled with [`@understudy-build/figure`](https://www.npmjs.com/package/@understudy-build/figure), adding zero runtime dependencies) and loads only when imported. Note that an open native modal `<dialog>` marks the rest of the page inert, including the panel — close the dialog, then step back in History to inspect it.
