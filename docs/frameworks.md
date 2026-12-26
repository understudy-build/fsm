# UI frameworks

Every UI adapter exports the same two hooks:

- **`useMachine(machine, options)`** creates an actor owned by the component (stops when the component unmounts). Compare to `@xstate/react`'s `useMachine`, except it returns one `view` (`state`, `data`, visit-bound `send`) instead of `[state, send]`.
- **[`useActor(actor, selector?)`](#share-an-actor-across-screens)** subscribes to an actor owned outside the component (combines XState's `useActorRef` + `useSelector`).

Install your framework separately. All four adapters return the exact same [`view`](api.md#narrow-a-live-view):

| Import                                            | Read view                                     | Send an event                         | Work starts on                                             |
| ------------------------------------------------- | --------------------------------------------- | ------------------------------------- | ---------------------------------------------------------- |
| `@understudy-build/fsm/react` (React 18 or later) | `editor`                                      | `editor.send.edit({ draft })`         | First committed subscription                               |
| `@understudy-build/fsm/vue` (Vue 3.5)             | `editor.value` in setup, `editor` in template | `editor.value.send.edit({ draft })`   | `onMounted` (or immediately in standalone `effectScope()`) |
| `@understudy-build/fsm/svelte` (Svelte 5)         | `editor.current`                              | `editor.current.send.edit({ draft })` | `onMount`                                                  |
| `@understudy-build/fsm/solid` (Solid 2)           | `editor()`                                    | `editor().send.edit({ draft })`       | `onSettled`                                                |

Server-side rendering starts no tasks, timers, or watches in any framework.

## Build a form in React

`useMachine` starts an actor on mount and stops it on unmount. Try submitting a title made of spaces. The schema rejects it before `save` starts, so the form can show the error and keep the draft.

```tsx
// post-form.tsx
import * as f from "@understudy-build/fsm"
import { useMachine } from "@understudy-build/fsm/react"
import type { SyntheticEvent } from "react"
import { z } from "zod"

const validTitle = z.string().trim().min(1, "Add a title")

export const post = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: f.on(f.data<{ title: string; error?: string }>, {
      // TypeScript infers { title: string; error?: string } for edit from draft.
      edit: f.stay(),
      submit: f.to("saving", ({ title }) => title),
    }),
    saving: f.on(f.schema(validTitle), {
      // TypeScript infers a string input from saving and a void result from saved.
      save: f.task({
        done: "saved",
        fail: f.to("draft", (title) => ({ title, error: "The post was not saved" })),
      }),
    }),
    saved: {},
  },
)

type Props = { save: f.TaskOf<typeof post, "save">; onSaved: () => void }

export function PostForm({ save, onSaved }: Props) {
  const view = useMachine(post, { tasks: { save } })
  if (view.state !== "draft") return <output>{view.state}</output>

  const { data, send } = view
  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault()
    const result = await send.submit().tasks.save
    result.match({
      done: () => onSaved(),
      refused: ({ reason }) => {
        // TypeScript infers f.Invalid<"saving"> from the destination schema.
        send.edit({ title: data.title, error: reason.issues[0]?.message ?? "Invalid title" })
      },
      // The machine handles failed saves. The other outcomes need no UI update.
      // TypeScript narrows the remaining statuses to "failed" | "cancelled" | "stale" | "stopped".
      otherwise: () => {},
    })
  }
  return (
    <form onSubmit={(event) => void submit(event)}>
      <input
        aria-label="Title"
        value={data.title}
        onChange={(event) => send.edit({ title: event.currentTarget.value })}
      />
      <button type="submit">Save</button>
      <output>{data.error}</output>
    </form>
  )
}
```

A refusal keeps the draft active and resolves the save promise with the same reason. Matching the task outcome handles both an immediate refusal and one that arrives after a [queued send](api.md#diagnose-a-missing-update). The next edit clears the error. For several fields, use [`reason.issues`](../README.md#validate-state-with-standard-schema) to find each field's path.

Once validation succeeds, `save` receives the trimmed title. A rejected save takes the `fail` route back to `draft`.

Use `view.match` to render by state. Omit `otherwise` when you want TypeScript to flag a missing handler each time you add a state. Include it to handle [all remaining states](api.md#narrow-a-live-view) together.

```tsx
import type * as f from "@understudy-build/fsm"

import type { post } from "./post-form.js"

export function PostStatus({ view }: { view: f.ViewOf<typeof post> }) {
  return view.match({
    draft: ({ data }) => <p>{data.error ?? "Draft"}</p>,
    saving: ({ data }) => <p>Saving {data}</p>,
    saved: () => <p>Saved</p>,
  })
}
```

To keep work alive after a component unmounts, [create a shared actor and read it with `useActor`](#share-an-actor-across-screens).

## Choose who owns the work

The React examples below use [the two auto-save modules](timing.md#auto-save-while-the-user-keeps-typing) saved beside the component as `auto-save.ts` and `auto-save-http.ts`.

Always define the `f.machine(...)` outside the component — passing a new machine reference resets the actor. Pass `key` in React when a prop change should start a fresh session:

```tsx
import { useMachine } from "@understudy-build/fsm/react"

import { draftWork } from "./auto-save-http.js"
import { drafts } from "./auto-save.js"

export function DraftEditor({ id }: { id: string }) {
  // Changing `key` stops the previous document's actor and starts a new one.
  // Inline `tasks` stay fresh on re-render without cancelling in-flight work.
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
      {/* `retry` is defined only in the `failed` state, so the button renders only when valid. */}
      {retry && (
        <button type="button" onClick={() => retry()}>
          Retry
        </button>
      )}
    </>
  )
}
```

- `key` is a React-only option on `useMachine`. In Vue, Svelte, and Solid, key the component itself.
- Inline `tasks`, `watch`, `onOutput`, and `onError` callbacks always use the latest committed render without restarting running work. Keep the same set of task, watch, and child names for a given `key`.

## Share an actor across screens

When state or in-flight work must outlive a component (or be read by several components), create the actor with `f.actor` and call `session.stop()` when the session ends. Pass the **actor** (not its `view`) via props or context, and subscribe with `useActor`:

```tsx
import * as f from "@understudy-build/fsm"
import { useActor } from "@understudy-build/fsm/react"

import { draftWork } from "./auto-save-http.js"
import { drafts } from "./auto-save.js"

type Session = f.ActorOf<typeof drafts>

export function openDocument(id: string): Session {
  return f.actor(drafts, { tasks: draftWork(id) })
}

export function SaveStatus({ session }: { session: Session }) {
  // With a selector, SaveStatus re-renders only when `state` changes (compared with Object.is).
  const status = useActor(session, ({ state }) => state)
  return <output>{status}</output>
}
```

Selectors compare by `Object.is`, so avoid returning a fresh object literal on every call (it will re-render on every commit). In React, an inline selector runs on every render in case it captured new props — wrap expensive selectors in `useCallback`.

## Find out why a component is stuck

In development, pass any un-selected `view` straight to [`explain(view)`](inspection.md) from `@understudy-build/fsm/inspect` to see the current state, recent events, running work, and why a task or timer did not start. Call `explain()` with no arguments to list every live actor and the file/line that created it. [Add one line](visual.md) to overlay interactive diagrams over your app, or [record a component](inspection.md#turn-a-bug-report-into-a-test) to turn a user bug report into a test.

## Choose what survives unmount

Suppose write `A` is in flight and a newer edit `C` is queued when the last UI component unmounts (and the `save` task declares `onUnsubscribe: "finish"`):

| How the actor is owned                             | When the last component unmounts                                                                |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `useMachine(drafts, ...)`                          | Stops the actor: aborts `A` and discards `C`.                                                   |
| `useActor(session)`                                | Keeps running: finishes `A` and immediately starts `C`, even with zero readers.                 |
| `useActor(session)` created with `run: "observed"` | Finishes in-flight `A` (`onUnsubscribe: "finish"`), then pauses until a reader returns for `C`. |

- With `run: "observed"`, work starts when the first component subscribes and pauses when the last unsubscribes. Pausing does not leave the state, so captured views stay valid.
- `session.stop()` is permanent and aborts even `"finish"` tasks. `session.get()` still holds the final snapshot if you want to resume later with `f.actor(drafts, { initial: session.get(), tasks })`.
- See [`examples/auto-save-react.tsx`](../examples/auto-save-react.tsx) for restoring textarea text across remounts, or [bind a persister](persistence.md#persist-in-ui-frameworks) to survive page reloads.

## Read a child from `useMachine`

Save the [shared editor machine](composition.md#share-a-child-across-states) in `editor.ts` alongside `auto-save.ts` and `auto-save-http.ts` (copy imports and `export const editor = ...`). Child and parallel region views live on `view.children.<name>` (and keyed children are a `ReadonlyMap` of views):

```tsx
import { useMachine } from "@understudy-build/fsm/react"

import { draftWork } from "./auto-save-http.js"
import { editor } from "./editor.js"

export function Editor({ id }: { id: string }) {
  const { state, send, children } = useMachine(editor, {
    key: id,
    children: { draft: { tasks: draftWork(id) } },
  })
  const { preview, resume, close, reopen } = send
  // `children.draft` is undefined before mount, during SSR, and while the editor is closed.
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

A commit inside a child re-renders the parent component too. For [parallel regions](composition.md#run-regions-that-share-events), `children.<region>` is always defined whenever the parallel state is active.

## Adapter lifecycle notes

React `useMachine` details:

- **Strict Mode**: double-subscribing in development does not duplicate requests. However, effects still run twice, so a second `send` fired from the same `useEffect` can resolve as `"stale"`.
- **Early sends**: a send from `useLayoutEffect` or a child component's `useEffect` runs before `useMachine` finishes subscribing. Its task starts once `useMachine` subscribes, and its promise resolves with the real outcome.
- **React `<Activity>`**: hiding an `<Activity>` stops work; showing it again restarts work in the parent's last state. A send fired inside a hidden `<Activity>` waits until the tree becomes visible (and never resolves if React discards the hidden tree), so drive loading indicators from `view.state` and use task promises for follow-up actions.
