# UI frameworks

Use `useMachine` if closing the screen should stop the work. Use [`useActor`](#share-an-actor-across-screens) if another part of the app owns the workflow. For a self-contained React component, start with [the upload example](../README.md#connect-a-ui).

Install the framework you use alongside `@local/fsm`. Outside a framework, [`f.observe(actor).get()`](api.md#narrow-a-live-view) returns the same view shape.

| Import                       | Read view                                     | Call action                                          | Connects on                                  |
| ---------------------------- | --------------------------------------------- | ---------------------------------------------------- | -------------------------------------------- |
| `@local/fsm/react`           | `editor`                                      | `editor.send.edit(...)` / `editor.actions.edit(...)` | First committed subscription                 |
| `@local/fsm/vue`             | `editor.value` in setup, `editor` in template | `editor.value.actions.edit({ draft })`               | `onMounted` (immediately in `effectScope()`) |
| `@local/fsm/svelte`          | `editor.current`                              | `editor.current.actions.edit({ draft })`             | `onMount`                                    |
| `@local/fsm/solid` (Solid 2) | `editor()`                                    | `editor().actions.edit({ draft })`                   | `onSettled`                                  |

Use `view.send` inside narrowed branches (`view.match`, `view.is`) where only legal events exist, and `view.actions` when destructuring all public events up front (unavailable events are typed as `?: never`).

## Choose who owns the work

The React examples use [the two auto-save modules](timing.md#auto-save-while-the-user-keeps-typing). Save them next to the components as `auto-save.ts` and `auto-save-http.ts`.

Define the machine outside the component so its identity stays stable across renders. Here each document gets its own editing session.

```tsx
import { useMachine } from "@local/fsm/react"
import { drafts } from "./auto-save.js"
import { draftWork } from "./auto-save-http.js"

export function DraftEditor({ id }: { id: string }) {
  const { state, actions } = useMachine(drafts, { key: id, tasks: draftWork(id) })
  const { edit, retry } = actions
  return (
    <>
      <textarea
        key={id}
        aria-label="Draft"
        onChange={(event) => edit({ draft: event.currentTarget.value })}
      />
      <output>{state._tag}</output>
      {retry && (
        <button type="button" onClick={() => retry()}>
          Retry
        </button>
      )}
    </>
  )
}
```

Changing the hook's `key` stops the previous actor. Changing the textarea's React `key` clears the uncontrolled input. Keep the same task, watch and child names within a session. React uses new callbacks after commit without restarting active work.

## Share an actor across screens

Start the actor when the document opens and call `session.stop()` when it closes. Pass the actor through props or context. Each component can subscribe to the smallest piece of state it needs with `useActor`.

```tsx
import * as f from "@local/fsm"
import { useActor } from "@local/fsm/react"
import { drafts } from "./auto-save.js"
import { draftWork } from "./auto-save-http.js"

type Session = f.ActorOf<typeof drafts>

export function openDocument(id: string): Session {
  return f.actor(drafts, { tasks: draftWork(id) }).start()
}

export function SaveStatus({ session }: { session: Session }) {
  const status = useActor(session, (state) => state._tag)
  return <output>{status}</output>
}
```

React compares selected values with `Object.is`. Editing the draft while the tag stays `"editing"` leaves the selected status unchanged. Returning a fresh object from the selector would trigger a render on each state change. Keep the actor itself in context to avoid broadcasting the entire view.

## Choose what survives unmount

Suppose write A is in flight and the latest edit C is queued when the last reader unmounts. This draft machine sets `onUnsubscribe: "finish"` on its save task.

| Owner                                      | After the last reader leaves                                                      |
| ------------------------------------------ | --------------------------------------------------------------------------------- |
| `useMachine(drafts, ...)`                  | Aborts A and discards C.                                                          |
| `useActor(session)` without `start()`      | Finishes A (`onUnsubscribe: "finish"`), then pauses until a reader returns for C. |
| `useActor(session)` with `session.start()` | Finishes A and immediately starts C on success, even with no readers.             |

- Unstarted shared actors start work on their first subscriber and pause ordinary work (keeping the visit) when the last subscriber leaves. `stop()` aborts even finishing tasks, clears listeners, and revokes captured actions while retaining the last state for a later restart.
- See [`examples/auto-save-react.tsx`](../examples/auto-save-react.tsx) for restoring textarea text across remounts.

## Adapter lifecycle notes

- React starts `useMachine` work after a committed subscription and reads task and output callbacks from the latest committed render without restarting active work. Strict Mode replays that subscription without duplicating requests; SSR and discarded renders start no work. Hiding a React `<Activity>` stops work if no subscription returns before the next microtask, and showing it again restarts work at the last parent state.
- Wrap expensive inline `useActor` selectors in `useCallback` in React (each new closure creates a fresh memo so it can capture updated props). Svelte caches selector outputs by state identity.
- Vue connects on `onMounted` inside components and immediately inside standalone `effectScope()`. Solid connects in `onSettled`.
- Pass [`persist: store.bind(key)`](persistence.md#persist-in-ui-frameworks) to `useMachine` to hydrate and persist a flat machine or child tree automatically across all four adapters (in React, changing the bound key switches sessions without repeating `key`).

## Read a child from `useMachine`

Save the [shared editor definition](composition.md#share-a-child-across-states) in `editor.ts` alongside the auto-save modules. Copy the imports, `open` and `editor`, stopping before `const screen`. Its shared group keeps the draft alive when you switch to preview.

All four adapters expose a child view at `children.<name>`. Keyed children use a `ReadonlyMap`. Check `view.hasChild(name)` before accessing a conditional child.

```tsx
import { useMachine } from "@local/fsm/react"
import { draftWork } from "./auto-save-http.js"
import { editor } from "./editor.js"

export function Editor({ id }: { id: string }) {
  const { state, actions, children } = useMachine(editor, {
    key: id,
    children: { draft: { tasks: draftWork(id) } },
  })
  const { preview, resume, close, reopen } = actions
  const draft = children.draft
  if (reopen) return <button onClick={() => reopen()}>Reopen</button>
  if (!draft) return null

  const { edit, retry } = draft.actions
  return (
    <>
      <textarea
        key={id}
        aria-label="Draft"
        readOnly={state._tag === "preview"}
        onChange={(event) => edit({ draft: event.currentTarget.value })}
      />
      <output>{draft.state._tag}</output>
      {retry && <button onClick={() => retry()}>Retry</button>}
      {preview && <button onClick={() => preview()}>Preview</button>}
      {resume && <button onClick={() => resume()}>Write</button>}
      {close && <button onClick={() => close()}>Close</button>}
    </>
  )
}
```

`children.draft` is `undefined` before mount (including SSR) and while closed. Child commits refresh the parent view even when the parent state stays unchanged.
