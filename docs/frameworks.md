# UI frameworks

Install only the framework you use alongside `@local/fsm`. Each adapter exports `useMachine` (component-owned actor) and `useActor` (externally owned actor), exposes declared child views at every depth, and accepts an optional selector in `useActor`. Outside a UI framework, use `f.observe(actor)` for the same live view shape.

| Import                       | Read view                                     | Call action                                          | Connects on                                  |
| ---------------------------- | --------------------------------------------- | ---------------------------------------------------- | -------------------------------------------- |
| `@local/fsm/react`           | `editor`                                      | `editor.send.edit(...)` / `editor.actions.edit(...)` | First committed subscription                 |
| `@local/fsm/vue`             | `editor.value` in setup, `editor` in template | `editor.value.actions.edit({ draft })`               | `onMounted` (immediately in `effectScope()`) |
| `@local/fsm/svelte`          | `editor.current`                              | `editor.current.actions.edit({ draft })`             | `onMount`                                    |
| `@local/fsm/solid` (Solid 2) | `editor()`                                    | `editor().actions.edit({ draft })`                   | `onSettled`                                  |

Use `view.send` inside narrowed branches (`view.match`, `view.is`) where only legal events exist, and `view.actions` when destructuring all public events up front (unavailable events are typed as `?: never`).

## Choose who owns the work

Use `useMachine` when a component owns the workflow and its work should stop on unmount. Define the machine outside the component so its identity stays stable across renders.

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

Changing the machine or `options.key` stops the previous actor. Keep child names fixed for a given key; updated task, watch, and output callbacks take effect without restarting active work.

Use `useActor` when a document or store owns the actor across component mounts, and call `session.stop()` when that owner closes.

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

Ownership decides what happens when the last reader unmounts while write A is in flight and C is queued:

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

## Read a child from `useMachine`

Declared children appear under `children.<name>` with `{ state, send, actions, children }` across all four adapters (see [`examples/editor-react.tsx`](../examples/editor-react.tsx)). Keyed children appear as `ReadonlyMap` views under `children.<name>`, and conditional children narrow with `view.hasChild(name)`.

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
