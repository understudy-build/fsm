# See, try and edit a machine

`@local/fsm/visual` opens a panel over your running app that shows where each machine stands, why the last event did nothing, and what the next one would do. You can also change the machine there, and your TypeScript changes with it.

Add one line to the entry file of the app, in any framework or none:

```js
if (import.meta.env.DEV) import("@local/fsm/visual").then(({ inspect }) => inspect())
```

Vite, SvelteKit, Nuxt and Astro define `import.meta.env.DEV`. With another bundler, test `process.env.NODE_ENV !== "production"`. Production builds drop the line and the module with it.

The panel has three modes: **Inspect** follows the app, **Simulate** tries events on a copy, and **Edit** changes the source.

## Find out why nothing happened

Use the app until it goes wrong. **Details**, at the bottom right, explains the last step in the words of [`explain`](inspection.md): which guard was false, which state takes the event, which work did not start.

- **What can happen next** lists the events that the state takes, the replies of its running work, and the events of its children. Press one to learn what it would do, without sending it.
- **History** lists every step, the ignored ones included. Pick one, or press `‹`, to see the diagram, the data and the explanation of that moment. The app does not move, and `Live` returns to the present.
- **Actors** lists every running machine by the name of its file, with its children below. A second actor of the same machine gets a number, and its tooltip has the line that created it.

## Try events on a copy

Press **Simulate**, then press events in the list or in the diagram. The copy starts at the step on screen, so go back first to try something else from an earlier one.

- Your services do not run. You answer for them: press `save.done` or `save.fail`.
- The clock stands still. A timer fires when you press it, after the ones due before it.
- Your mappers, guards and rules do run. One that writes outside the machine writes for real.
- An event carries the data that it carried last time. The panel cannot know what a new one needs, so press **+ data** and write it as JSON.
- An event that the state does not take is sent too, and Details says why it was ignored.
- Step back and send something else to start another branch. The menu next to History switches between them.
- **Reset** drops the branches and starts at the first step that the panel has, usually the initial state. In Inspect it opens a simulation there, because only your app can restart its own actor.

## Edit the source

The browser cannot write files, so a tool on your machine does. Run it in the project that holds the machines, then press **Edit**:

```sh
npx fsm-visual
```

It uses the TypeScript that your project has, 5.9 or later.

1. **Pick** a state or an event in the diagram. The state that the app is in comes picked.
2. **Change** it on the left. The diagram follows at once, and the file stays as it is.
3. **Save** on the right, where every change waits in plain words, with the lines it touches in the file. **Undo** takes back the last one.

| To                      | Do                                                                            | In the source                                                       |
| ----------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Move an arrow           | Drag its event onto another state, or pick the event and choose **Leads to**  | Changes the name of the destination and nothing else                |
| Add an event            | Pick the state it starts from, and fill in **Add an event**                   | Adds a property                                                     |
| Add a state             | Add an event that leads to **A new state…**, since every state needs a way in | Adds the property and an empty row                                  |
| Rename a state          | Pick it and change **Name**                                                   | Changes its key and every place in the machine that names it        |
| Delete a state or event | Pick it and press **Delete**                                                  | Removes the row or property. For a reply, the work with its replies |

Your file stays the only definition of the machine. An edit replaces the characters it is about, so mappers, comments, types and formatting elsewhere stay as they are. If the file changed on disk in between, Save shows the new diff and does not write.

After each edit, your TypeScript checks the project with the change applied. A message appears on the state or event that causes it, with a link to the line. Delete a state that others lead to, and each of those events shows its problem until it leads somewhere else. You can save with problems left, for instance to write a mapper that a new destination needs.

A running actor keeps the old machine until the page reloads, and so does a simulation. Most development servers reload after a save, and the panel then opens in Edit again. Otherwise press **Reload page**.

## Read the diagram

A card is a state. A label on an arrow is what causes the move, and a line inside a card is something that does not leave the state.

| Mark | Meaning                                                               |
| ---- | --------------------------------------------------------------------- |
| `·`  | The event updates the data and stays in the state.                    |
| `↺`  | The event enters the same state again, so its work restarts.          |
| `↻`  | A task.                                                               |
| `◷`  | A timer. The active state counts down.                                |
| `≈`  | A stream that `watch` reads.                                          |
| `◫`  | A child machine. It has its own entry under Actors.                   |
| `▥`  | A parallel region. Its machine has a diagram of its own.              |
| `ƒ`  | A rule that `when` checks after each step.                            |
| `!`  | A problem that your last edit caused, or a state that does not exist. |

Events that a whole group shares sit in one card, `any of <group>`.

| Key                             | What it does                                    |
| ------------------------------- | ----------------------------------------------- |
| Arrow keys in the diagram       | Move between events and states                  |
| `Enter`, `Escape`               | Pick an event, or send it in Simulate. Clear it |
| Arrow keys in History           | Walk through the past                           |
| `↑` and `↓` on the panel's edge | Resize the panel                                |

## Open a recording

[`record`](inspection.md#turn-a-bug-report-into-a-test) turns a session into JSON. Choose the actor of the same machine, press **Recording**, then **Open recording**, and pick the file, or pass both from code:

```ts
import * as f from "@local/fsm"
import { record } from "@local/fsm/inspect"
import { inspect } from "@local/fsm/visual"

const door = f.machine("shut", { shut: { open: "open" }, open: { shut: "shut" } })
const app = f.actor(door)
app.attempt("shut")
app.attempt("open")
const report = JSON.stringify(record(app))

inspect(door, { recording: JSON.parse(report) })
```

The machine runs again with the recorded replies, on a virtual clock and without your services. If your code has changed since and no longer does the same, the panel names the first step that differs. Simulate works from any of its steps, so you can try what the user could have done instead.

**Save recording**, in the same menu, downloads the steps of the actor on screen. It is the only way data leaves the panel: nothing is sent, and only the size of the panel and the name of the actor you were editing are stored, in `localStorage` and `sessionStorage`. The file holds the data of every event and state, secrets included.

On screen, the panel hides values whose name looks like a secret, such as `password`, `token` or `cardNumber`, until you ask for one. It judges by name only, so a password in a field called `text` is visible. Getters run when you ask.

## Open one actor from code

`inspect` takes what `explain` takes: an actor, a child, or the view that `useMachine` returns.

```ts
import * as f from "@local/fsm"
import { inspect } from "@local/fsm/visual"

const door = f.machine("shut", { shut: { open: "open" }, open: { shut: "shut" } })
const app = f.actor(door)
const inspector = inspect(app)
app.attempt("open")
inspector.close()
```

A production build keeps no past and no table to draw. There, `inspect(app)` shows the steps and the data from that call on, without a diagram.

## What stays read only

The tool compares what it reads in the source with the machine that runs, and compares again after each edit. If the result is not exactly the edit you asked for, it changes nothing and says why. These parts show the reason and a link to the line:

- destinations that code computes, such as `f.to(next, ...)` or a function call
- rows and events that come from a spread, another file, or a constant that serves several places
- `stay` events, because they have no destination. You can delete them
- renaming or deleting a group, and the first event that a group shares
- states of a [machine with a contract](api.md#use-existing-state-and-event-types), because its type lists them too
- deleting the state that the machine or a group starts in
- events that regions handle together. Edit them in the machine of the region

A machine that code assembles, for example in a loop, is not found at all. The inspector still draws it.

## Who can reach the tool

`fsm-visual` listens on `127.0.0.1` and answers only pages that this machine serves, on `localhost` or `127.0.0.1`. It takes no file path from the page, and refuses files that a symbolic link brings in from outside the directory. While it runs, any page on your `localhost` can ask it for an edit, so stop it when you are done.

| Need                                       | Command                                                           |
| ------------------------------------------ | ----------------------------------------------------------------- |
| Edit one package of a repository           | `npx fsm-visual packages/app`                                     |
| Use another port                           | `npx fsm-visual --port 4800`, with `inspect(app, { port: 4800 })` |
| Open lines in an editor other than VS Code | `npx fsm-visual --editor "idea://open?file={file}&line={line}"`   |

The panel says "Start the editor" when it gets no answer. If the tool runs and **Connect** does not help, check that the page itself comes from `localhost`, and that its `connect-src` policy allows `http://127.0.0.1:4700`. Safari blocks the request from an `https` page.

## What it costs

The panel is 43 kB gzipped, and only a page that imports it loads it. It adds no dependency to your app: the drawing code of [`figure`](https://www.npmjs.com/package/@understudy-build/figure) ships inside it.

A modal `<dialog>` makes the rest of the page inert, the panel included. Close the dialog, then step back to the moment it was open.
