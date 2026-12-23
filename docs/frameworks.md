# UI frameworks

`useMachine` creates an actor that stops with the component. [`useActor`](#share-an-actor-across-screens) reads one that another part of the app owns. For a self-contained React component, start with [the post form](../README.md#build-a-form-in-react).

Install your framework separately. All four adapters export both hooks, and both return the same [view](api.md#narrow-a-live-view).

| Import                                 | Read view                                     | Send an event                         | Work starts on                                          |
| -------------------------------------- | --------------------------------------------- | ------------------------------------- | ------------------------------------------------------- |
| `@local/fsm/react` (React 18 or later) | `editor`                                      | `editor.send.edit({ draft })`         | The first committed subscription                        |
| `@local/fsm/vue` (Vue 3.5)             | `editor.value` in setup, `editor` in template | `editor.value.send.edit({ draft })`   | `onMounted`, or at once in a standalone `effectScope()` |
| `@local/fsm/svelte` (Svelte 5)         | `editor.current`                              | `editor.current.send.edit({ draft })` | `onMount`                                               |
| `@local/fsm/solid` (Solid 2)           | `editor()`                                    | `editor().send.edit({ draft })`       | `onSettled`                                             |

Rendering a component on the server starts no work.

## Choose who owns the work

The React examples use [the two auto-save modules](timing.md#auto-save-while-the-user-keeps-typing). Save them next to the components as `auto-save.ts` and `auto-save-http.ts`.

Define the machine outside the component: a new machine object starts a new actor. Here each document gets its own editing session.

```tsx
import { useMachine } from "@local/fsm/react"
import { drafts } from "./auto-save.js"
import { draftWork } from "./auto-save-http.js"

export function DraftEditor({ id }: { id: string }) {
  const { state, send } = useMachine(drafts, { key: id, tasks: draftWork(id) })
  const { edit, retry } = send
  return (
    <>
      <textarea
        key={id}
        aria-label="Draft"
        onChange={(event) => edit({ draft: event.currentTarget.value })}
      />
      <output>{state}</output>
      {retry && (
        <button type="button" onClick={() => retry()}>
          Retry
        </button>
      )}
    </>
  )
}
```

A new `key` stops the previous actor and starts another. `key` is a React option: in the other adapters, key the component instead.

You can pass inline `tasks` and callbacks. The hook uses the ones from the latest committed render and leaves active work running. Keep the same task, watch and child names for a given `key`.

## Share an actor across screens

Create the actor when the document opens and call `session.stop()` when it closes. Pass the actor itself through props or context, not its view, so that each component re-renders only for what it selects.

```tsx
import * as f from "@local/fsm"
import { useActor } from "@local/fsm/react"
import { drafts } from "./auto-save.js"
import { draftWork } from "./auto-save-http.js"

type Session = f.ActorOf<typeof drafts>

export function openDocument(id: string): Session {
  return f.actor(drafts, { tasks: draftWork(id) })
}

export function SaveStatus({ session }: { session: Session }) {
  const status = useActor(session, ({ state }) => state)
  return <output>{status}</output>
}
```

Selected values compare with `Object.is`, so a selector that returns a fresh object re-renders on each commit. In React, an inline selector runs again on every render, because it can capture new props: wrap an expensive one in `useCallback`.

## Find out why a component is stuck

In development, pass what either hook returns to [`explain`](inspection.md) from `@local/fsm/inspect`, when the hook has no selector. `console.log(explain(view))` prints the state, the recent events, the work it waits for and the work that did not start. `explain()` lists every running actor with the line that created it. [One line](visual.md) shows them as diagrams over the page, in every framework. [Record a component](inspection.md#turn-a-bug-report-into-a-test) to turn a user's bug into a test.

## Choose what survives unmount

Suppose write A is in flight and the latest edit C is queued when the last reader unmounts. This draft machine sets `onUnsubscribe: "finish"` on its save task.

| Owner                                               | After the last reader leaves                                                      |
| --------------------------------------------------- | --------------------------------------------------------------------------------- |
| `useMachine(drafts, ...)`                           | Aborts A and discards C.                                                          |
| `useActor(session)`                                 | Finishes A and immediately starts C on success, even with no readers.             |
| `useActor(session)`, created with `run: "observed"` | Finishes A (`onUnsubscribe: "finish"`), then pauses until a reader returns for C. |

- With `run: "observed"`, work starts on the first subscriber and pauses when the last one leaves. A pause does not leave the state, so sends still work after it.
- `stop()` is final and aborts even finishing tasks. `get()` keeps the last state, so `f.actor(drafts, { initial: session.get(), tasks })` picks up from there.
- [`examples/auto-save-react.tsx`](../examples/auto-save-react.tsx) restores the textarea text across remounts.
- To survive a reload, [bind a persister](persistence.md#persist-in-ui-frameworks) to `useMachine`.

## Read a child from `useMachine`

Save the [shared editor definition](composition.md#share-a-child-across-states) in `editor.ts` alongside the auto-save modules. Copy the imports and `editor`, stopping before `const screen`. Its shared group keeps the draft alive when you switch to preview.

A child's view is at `children.<name>`. Keyed children are a `ReadonlyMap` of views.

```tsx
import { useMachine } from "@local/fsm/react"
import { draftWork } from "./auto-save-http.js"
import { editor } from "./editor.js"

export function Editor({ id }: { id: string }) {
  const { state, send, children } = useMachine(editor, {
    key: id,
    children: { draft: { tasks: draftWork(id) } },
  })
  const { preview, resume, close, reopen } = send
  const draft = children.draft
  if (reopen) return <button onClick={() => reopen()}>Reopen</button>
  if (!draft) return null

  const { edit, retry } = draft.send
  return (
    <>
      <textarea
        key={id}
        aria-label="Draft"
        readOnly={state === "preview"}
        onChange={(event) => edit({ draft: event.currentTarget.value })}
      />
      <output>{draft.state}</output>
      {retry && <button onClick={() => retry()}>Retry</button>}
      {preview && <button onClick={() => preview()}>Preview</button>}
      {resume && <button onClick={() => resume()}>Write</button>}
      {close && <button onClick={() => close()}>Close</button>}
    </>
  )
}
```

The view of a [region](composition.md#run-regions-that-share-events) is at `children.<name>` too, and is there whenever its state is.

`children.draft` is `undefined` before mount, on the server and while closed. A commit in the child re-renders the parent component too.

## Adapter lifecycle notes

These apply to `useMachine` in React.

- Strict Mode subscribes twice without duplicating requests. It also runs effects twice, so in development one of two sends made from an effect can resolve as `stale`.
- A send from `useLayoutEffect`, or from the `useEffect` of a child component, runs before `useMachine` subscribes. Its task starts with the subscription, and its promise resolves with the real outcome.
- Hiding an `<Activity>` stops the work, and showing it again restarts it at the last state of the parent machine.
- A send from a hidden `<Activity>` waits until the tree is shown. If React removes the tree first, the promise never resolves, so drive spinners from `view.state` and use the promise for follow-up work.
