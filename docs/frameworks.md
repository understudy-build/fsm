# UI frameworks

Use `useMachine(machine, options)` for work owned by one component. Unmounting the component stops its actor. Use [`useActor(actor, selector?)`](#share-an-actor-across-screens) to read an existing actor that another owner will stop.

Install your framework separately. Each adapter exposes the same [view](api.md#narrow-a-live-view) through its framework’s reactive API.

| Import                                               | Read view                                     | Send an event                         | Work starts on                                             |
| ---------------------------------------------------- | --------------------------------------------- | ------------------------------------- | ---------------------------------------------------------- |
| `@understudy-build/fsm/react` (React 18 or later)    | `editor`                                      | `editor.send.edit({ draft })`         | First committed subscription                               |
| `@understudy-build/fsm/vue` (Vue 3.3 or later)       | `editor.value` in setup, `editor` in template | `editor.value.send.edit({ draft })`   | `onMounted` (or immediately in standalone `effectScope()`) |
| `@understudy-build/fsm/svelte` (Svelte 5.7 or later) | `editor.current`                              | `editor.current.send.edit({ draft })` | `onMount`                                                  |
| `@understudy-build/fsm/solid` (Solid 2)              | `editor()`                                    | `editor().send.edit({ draft })`       | `onSettled`                                                |

Server rendering a component with `useMachine` starts no tasks, timers or watches. Jump to [React](#build-a-form-in-react), [Vue](#vue), [Svelte](#svelte) or [Solid](#solid).

## Build a form in React

Install Zod with `pnpm add zod@4`. Save this component as [`post-form.tsx`](../examples/post-form.tsx). Try submitting a title made of spaces. The schema rejects it before `save` starts, so the form can show the error and keep the draft.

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

A refusal keeps the draft active and resolves the save promise with the same reason. Matching the task outcome handles both an immediate refusal and one that arrives after a [queued send](api.md#diagnose-a-missing-update). The next edit clears the error. For several fields, use [`reason.issues`](persistence.md#display-a-field-error) to find each field's path.

Once validation succeeds, `save` receives the trimmed title. A rejected save takes the `fail` route back to `draft`.

The `draft` check narrows both `data` and `send`. TypeScript would reject `send.submit()` in `saving`. Capturing the draft’s `send` also keeps a [delayed callback](api.md#reject-stale-clicks) from submitting a later draft after the actor leaves and re-enters `draft`.

Use [`view.match`](reference/matching.md) to render every state. Omit `otherwise` if you want TypeScript to flag missing handlers when you add a state.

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

## Vue

In a Vue component, read the view through `.value` in setup code. Vue unwraps it in the template. This button shows a hint for five seconds. Pressing it again hides the hint early and cancels the timer.

```vue
<script setup lang="ts">
import * as f from "@understudy-build/fsm"
import { useMachine } from "@understudy-build/fsm/vue"

const hint = f.machine("hidden", {
  hidden: { toggle: "visible" },
  visible: { toggle: "hidden", expire: f.after(5_000, "hidden") },
})

const view = useMachine(hint)
</script>

<template>
  <button type="button" @click="view.send.toggle()">
    {{ view.state === "visible" ? "Hide hint" : "Show hint" }}
  </button>
  <p v-if="view.state === 'visible'">Press / to search.</p>
</template>
```

## Svelte

Read `view.current` inside the template or event handler so each interaction uses the latest visit. The timer stops if the component unmounts while the hint is visible.

```svelte
<script lang="ts">
  import * as f from "@understudy-build/fsm"
  import { useMachine } from "@understudy-build/fsm/svelte"

  const hint = f.machine("hidden", {
    hidden: { toggle: "visible" },
    visible: { toggle: "hidden", expire: f.after(5_000, "hidden") },
  })

  const view = useMachine(hint)
</script>

<button type="button" onclick={() => view.current.send.toggle()}>
  {view.current.state === "visible" ? "Hide hint" : "Show hint"}
</button>
{#if view.current.state === "visible"}
  <p>Press / to search.</p>
{/if}
```

## Solid

Use Solid 2 with `@solidjs/web` 2. Call the accessor inside JSX and the click handler. Reading it once at the top of the component would capture the initial visit.

```tsx
/** @jsxImportSource @solidjs/web */
import * as f from "@understudy-build/fsm"
import { useMachine } from "@understudy-build/fsm/solid"

const hint = f.machine("hidden", {
  hidden: { toggle: "visible" },
  visible: { toggle: "hidden", expire: f.after(5_000, "hidden") },
})

export function Hint() {
  const view = useMachine(hint)
  return (
    <>
      <button type="button" onClick={() => view().send.toggle()}>
        {view().state === "visible" ? "Hide hint" : "Show hint"}
      </button>
      {view().state === "visible" && <p>Press / to search.</p>}
    </>
  )
}
```

## Choose who owns the work

| What needs to survive                  | Where to keep it                                                                                                |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| A value while a watch is paused        | Store it in state. The [next watch run](activities.md#keep-live-handles-out-of-state) can read it with `get()`. |
| A subscription across state changes    | Declare the watch on a [group](../examples/video.ts) shared by those states. Keep its key stable.               |
| A connection while the actor is paused | Let the caller own and close the connection. Each watch run subscribes to it and removes its own listener.      |
| Work after a component unmounts        | [Create the actor outside the component](#share-an-actor-across-screens) with the default `f.actor` lifetime.   |
| State across actor restarts            | [Persist the snapshot](persistence.md#save-and-restore-a-snapshot). New watch runs acquire fresh handles.       |

### Reset an actor when a prop changes

Copy [`auto-save.ts`](../examples/auto-save.ts) and [`auto-save-http.ts`](../examples/auto-save-http.ts) beside the component and install Valibot with `pnpm add valibot`. The [auto-save guide](timing.md#auto-save-while-the-user-keeps-typing) explains how the machine queues edits.

In React, define the machine outside the component. A new machine reference or a change to the `key` option on `useMachine` replaces the actor. Change the component’s React key to reset its local state too.

```tsx
import { useMachine } from "@understudy-build/fsm/react"

import { draftWork } from "./auto-save-http.js"
import { drafts } from "./auto-save.js"

export function DraftEditor({ id }: { id: string }) {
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
- Inline `tasks`, `watch`, `onOutput`, and `onError` callbacks always use the latest committed render without restarting running work. A task made with `f.run` can gain or lose its override between renders, and its next run uses the latest one. Keep the same set of other tasks and of watches for a given `key`.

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

Selectors compare by `Object.is`, so avoid returning a fresh object literal on every call (it will re-render on every commit). Vue needs 3.4 for this; Vue 3.3 re-renders on every commit. In React, an inline selector runs on every render in case it captured new props — wrap expensive selectors in `useCallback`.

## Find out why a component is stuck

In development, pass any un-selected `view` straight to [`explain(view)`](inspection.md) from `@understudy-build/fsm/inspect` to see the current state, recent events, running work, and why a task or timer did not start. Call `explain()` with no arguments to list every live actor and the file/line that created it. [Add one line](visual.md) to overlay interactive diagrams over your app, or [record a component](inspection.md#turn-a-bug-report-into-a-test) to turn a user bug report into a test.

## Choose what survives unmount

Suppose write `A` is in flight and a newer edit `C` is queued when the last UI component unmounts (and the `save` task declares `onUnsubscribe: "finish"`):

| How the actor is owned                             | When the last component unmounts                                                                |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `useMachine(drafts, ...)`                          | Stops the actor: aborts `A` and discards `C`.                                                   |
| `useActor(session)`                                | Keeps running: finishes `A` and immediately starts `C`, even with zero readers.                 |
| `useActor(session)` created with `run: "observed"` | Finishes in-flight `A` (`onUnsubscribe: "finish"`), then pauses until a reader returns for `C`. |

- With `run: "observed"`, the last unsubscribe pauses the actor. Captured views and child handles stay valid, but [watches restart](activities.md#keep-live-handles-out-of-state) when a subscriber returns.
- `session.stop()` is permanent and aborts even `"finish"` tasks. `session.get()` still holds the final snapshot if you want to resume later with `f.actor(drafts, { initial: session.get(), tasks })`.
- See [`examples/auto-save-react.tsx`](../examples/auto-save-react.tsx) for restoring textarea text across remounts, or [bind a persister](persistence.md#persist-in-ui-frameworks) to survive page reloads.

## Read a child from `useMachine`

Copy [`editor.ts`](../examples/editor.ts) alongside [the two auto-save files](#choose-who-owns-the-work). The editor [shares a child across states](composition.md#share-a-child-across-states). Read each child or parallel region at `view.children.<name>`. Keyed children expose a `ReadonlyMap` of views.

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
- **Hot reload**: saving a file with a component that calls `useMachine` starts its machine again, because React then discards what `useMemo` holds. To keep your place while you edit a screen, [share an actor](#share-an-actor-across-screens) from another file.
- **Early sends**: a send from `useLayoutEffect` or a child component's `useEffect` runs before `useMachine` finishes subscribing. Its task starts once `useMachine` subscribes, and its promise resolves with the real outcome.
- **React `<Activity>`**: hiding an `<Activity>` stops work; showing it again restarts work in the parent's last state. To keep work running while hidden, [own the actor above the boundary](#share-an-actor-across-screens) with the default `f.actor` lifetime. A send fired inside a hidden `<Activity>` waits until the tree becomes visible (and never resolves if React discards the hidden tree), so drive loading indicators from `view.state` and use task promises for follow-up actions.
