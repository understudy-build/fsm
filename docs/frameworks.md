# UI frameworks

Build a post form in [React](#react), [Vue](#vue), [Svelte](#svelte) or [Solid](#solid). All four use the same machine to validate a title, save it over HTTP and let the writer retry a failed save.

## Build a form

In a project with your framework installed, add the library and Zod.

```sh
pnpm add @understudy-build/fsm zod@4
```

Save [`post.ts`](../examples/post.ts) beside your component. The form sends `POST /api/posts` with a JSON body such as `{ "title": "Field notes" }`. Any 2xx response counts as success. Change the URL in `save` to use your own endpoint.

```ts
// post.ts
import * as f from "@understudy-build/fsm"
import { z } from "zod"

const validTitle = z.string().trim().min(1, "Add a title")

export const post = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: f.on(f.data<{ title: string; error?: string }>, {
      edit: f.stay(),
      submit: f.to("saving", ({ title }) => title),
    }),
    saving: f.on(f.schema(validTitle), {
      save: f.task({
        done: "saved",
        fail: f.to("draft", (title) => ({ title, error: "The post was not saved" })),
      }),
    }),
    saved: {},
  },
)

export const save: f.TaskOf<typeof post, "save"> = async (title, { signal }) => {
  const response = await fetch("/api/posts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
    signal,
  })
  if (!response.ok) throw new Error(`Save failed (HTTP ${response.status})`)
}

export async function submit(view: f.ViewOf<typeof post>, onSaved?: () => void) {
  if (view.state !== "draft") return

  const { data, send } = view
  const result = await send.submit().tasks.save
  result.match({
    done: () => onSaved?.(),
    refused: ({ reason }) => {
      send.edit({ title: data.title, error: reason.issues[0]?.message ?? "Invalid title" })
    },
    otherwise: () => {},
  })
}
```

A draft can be blank, so the machine validates the title only when it tries to enter `saving`. `f.schema` accepts a synchronous [Standard Schema](persistence.md#validate-state-fields) validator. Zod trims the title before checking its length, so `save` receives the trimmed string.

- **Blank title.** The machine refuses `submit` and stays in `draft`. No request starts. The task promise resolves with `refused`, and `send.edit` adds the first [validation issue](persistence.md#display-a-field-error) to the draft. The next edit replaces the draft and clears the error.
- **Failed request.** A network error or a non-2xx response takes the task’s `fail` route. The writer gets the trimmed title back and can press Save again.
- **Successful request.** The machine enters `saved`. Use `done` for a follow-up such as navigation. The form already renders the machine’s state, so [the remaining outcomes](work.md#read-a-task-outcome) need no callback.

Awaiting `send.submit().tasks.save` also handles a refusal that arrives after a [queued send](api.md#diagnose-a-missing-update). TypeScript infers `f.Invalid<"saving">` for `reason` and a string input for `save` from the same schema.

## Connect the form

`useMachine(post, { tasks: { save } })` gives each component instance its own actor. Unmounting it stops the actor and aborts the request through `signal`. Server rendering starts no tasks, timers or watches.

Try saving a title made of spaces, then type `Field notes` and save again. The error should clear on the first keystroke. While the request is pending, the form shows `saving` in place of the submit button, so a second click cannot start another request. For custom labels, use [`view.match`](reference/matching.md) to cover every state.

| Framework              | Read the [view](api.md#narrow-a-live-view) | Work starts on                                             |
| ---------------------- | ------------------------------------------ | ---------------------------------------------------------- |
| [React](#react) 18+    | `view`                                     | First committed subscription                               |
| [Vue](#vue) 3.3+       | `view.value` in setup, `view` in templates | `onMounted` or immediately in a standalone `effectScope()` |
| [Svelte](#svelte) 5.7+ | `view.current`                             | `onMount`                                                  |
| [Solid](#solid) 2      | `view()`                                   | `onSettled`                                                |

### React

Render `<PostForm />` to use the HTTP task. Pass `save` to use your own service or `onSaved` to respond to success. In [`post-form.tsx`](../examples/post-form.tsx), the early return narrows `view` to `draft`, where both `data.title` and `send.edit` are available.

```tsx
// post-form.tsx
import { useMachine } from "@understudy-build/fsm/react"

import { post, save as savePost, submit } from "./post.js"

type Props = { save?: typeof savePost; onSaved?: () => void }

export function PostForm({ save = savePost, onSaved }: Props) {
  const view = useMachine(post, { tasks: { save } })
  if (view.state !== "draft") return <output>{view.state}</output>

  const { data, send } = view
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void submit(view, onSaved)
      }}
    >
      <label>
        Title
        <input
          value={data.title}
          onChange={(event) => send.edit({ title: event.currentTarget.value })}
        />
      </label>
      <button type="submit">Save</button>
      <output>{data.error}</output>
    </form>
  )
}
```

### Vue

Vue unwraps the computed ref in the template. The input handler reads `view.value` in setup code. Use `:value` and `@input` so edits go through the machine.

```vue
<script setup lang="ts">
import { useMachine } from "@understudy-build/fsm/vue"

import { post, save, submit } from "./post.js"

const view = useMachine(post, { tasks: { save } })

function edit(event: Event) {
  if (event.currentTarget instanceof HTMLInputElement) {
    view.value.send.edit?.({ title: event.currentTarget.value })
  }
}
</script>

<template>
  <form v-if="view.state === 'draft'" @submit.prevent="submit(view)">
    <label>
      Title
      <input :value="view.data.title" @input="edit" />
    </label>
    <button type="submit">Save</button>
    <output>{{ view.data.error }}</output>
  </form>
  <output v-else>{{ view.state }}</output>
</template>
```

### Svelte

Read `view.current` in the template and again when the handler runs. A reference captured when the component mounts would still point to the first draft after a failed save.

```svelte
<script lang="ts">
  import { useMachine } from "@understudy-build/fsm/svelte"

  import { post, save, submit } from "./post.js"

  const view = useMachine(post, { tasks: { save } })
</script>

{#if view.current.state === "draft"}
  <form
    onsubmit={(event) => {
      event.preventDefault()
      void submit(view.current)
    }}
  >
    <label>
      Title
      <input
        value={view.current.data.title}
        oninput={(event) => view.current.send.edit?.({ title: event.currentTarget.value })}
      />
    </label>
    <button type="submit">Save</button>
    <output>{view.current.data.error}</output>
  </form>
{:else}
  <output>{view.current.state}</output>
{/if}
```

### Solid

Use Solid 2 with `@solidjs/web` 2. In [`post-form-solid.tsx`](../examples/post-form-solid.tsx), [`f.select(view(), "draft")`](api.md#select-a-view) gives `<Show>` the draft view or `undefined`. A boolean check on `view().state` cannot narrow a later call to `view()`. The `draft()` accessor stays current while the writer types, and `<Show>` keeps the same input mounted.

```tsx
/** @jsxImportSource @solidjs/web */
import * as f from "@understudy-build/fsm"
import { useMachine } from "@understudy-build/fsm/solid"
import { Show } from "solid-js"

import { post, save, submit } from "./post.js"

export function PostForm() {
  const view = useMachine(post, { tasks: { save } })

  return (
    <Show when={f.select(view(), "draft")} fallback={<output>{view().state}</output>}>
      {(draft) => (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void submit(draft())
          }}
        >
          <label>
            Title
            <input
              value={draft().data.title}
              onInput={(event) => draft().send.edit({ title: event.currentTarget.value })}
            />
          </label>
          <button type="submit">Save</button>
          <output>{draft().data.error}</output>
        </form>
      )}
    </Show>
  )
}
```

## Choose who owns the work

Use `useMachine` for a form that belongs to one screen. If a save must continue after the writer leaves, create the actor outside the component and [subscribe with `useActor`](#share-an-actor-across-screens).

| What needs to survive                  | Where to keep it                                                                                                |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| A value while a watch is paused        | Store it in state. The [next watch run](activities.md#keep-live-handles-out-of-state) can read it with `get()`. |
| A subscription across state changes    | Declare the watch on a [group](../examples/video.ts) shared by those states. Keep its key stable.               |
| A connection while the actor is paused | Let the caller own and close the connection. Each watch run subscribes to it and removes its own listener.      |
| Work after a component unmounts        | [Create the actor outside the component](#share-an-actor-across-screens) with the default `f.actor` lifetime.   |
| State across actor restarts            | [Persist the snapshot](persistence.md#save-and-restore-a-snapshot). New watch runs acquire fresh handles.       |

### Reset an actor when a prop changes

When the writer switches posts, give the next form a fresh actor. In React, `useMachine(post, { key: postId, tasks: { save } })` resets the actor when `postId` changes. A new machine reference also resets the actor, so define `post` outside the component. Use a component key to reset local UI state too.

Only the React adapter accepts a `key` option. In Vue, use `<PostForm :key="postId" />`. In Svelte, wrap the form in `{#key postId}…{/key}`. In Solid, use a keyed `<Show>` with the post ID as its condition and create the form inside its callback.

## Share an actor across screens

To keep saving after the form closes, let the screen that opens the form create the actor. Call `openPost()` once per editing session. Pass the actor to the form and any other readers through props or context. The owner calls `session.stop()` when the session ends.

```ts
import * as f from "@understudy-build/fsm"

import { post, save } from "./post.js"

export function openPost(): f.ActorOf<typeof post> {
  return f.actor(post, { tasks: { save } })
}
```

In any of the four forms, import `useActor` from the same adapter and replace the `useMachine` call with `const view = useActor(session)`. The input and submit handlers stay the same.

For a status indicator elsewhere on the page, select just the state with `const status = useActor(session, ({ state }) => state)`. Read it as `status` in React, `status.value` in Vue setup, `status.current` in Svelte or `status()` in Solid. Typing changes the title but leaves the state at `draft`, so the indicator can skip those updates.

Selectors compare results with `Object.is`. Returning a fresh object on every call defeats that comparison. Vue needs 3.4 for this optimization. In React, an inline selector runs on every render in case it captured new props. Wrap expensive selectors in `useCallback`.

## Find out why a component is stuck

In development, pass the full view to [`f.explain(view)`](inspection.md) to see the current state, recent events, running work, and why a task or timer did not start. Call `f.explain()` with no arguments to list every live actor and the file/line that created it. [Add one line](visual.md) to overlay interactive diagrams over your app, or [record a component](inspection.md#turn-a-bug-report-into-a-test) to turn a user bug report into a test.

## Choose what survives unmount

The [auto-save machine](timing.md#auto-save-while-the-user-keeps-typing) goes a step further. It lets the writer keep typing during a save. Suppose write `A` is in flight and edit `C` is queued when the last reader unmounts. Its `save` task declares `onUnsubscribe: "finish"`.

| How the actor is owned                             | When the last component unmounts                                                                |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `useMachine(drafts, ...)`                          | Stops the actor: aborts `A` and discards `C`.                                                   |
| `useActor(session)`                                | Keeps running: finishes `A` and immediately starts `C`, even with zero readers.                 |
| `useActor(session)` created with `run: "observed"` | Finishes in-flight `A` (`onUnsubscribe: "finish"`), then pauses until a reader returns for `C`. |

- With `run: "observed"`, the last unsubscribe pauses the actor. Captured views and child handles stay valid, but when a subscriber returns, [watches restart](activities.md#keep-live-handles-out-of-state) and [`f.after` and `f.debounce` start their full delay again](timing.md#absolute-deadlines-and-debounce).
- `session.stop()` is permanent and aborts even `"finish"` tasks. `session.get()` still holds the final snapshot if you want to resume later with `f.actor(drafts, { initial: session.get(), tasks })`.
- See [`examples/auto-save-react.tsx`](../examples/auto-save-react.tsx) for restoring textarea text across remounts, or [bind a persister](persistence.md#persist-in-ui-frameworks) to survive page reloads.

## Read a child from `useMachine`

A form can also belong to a larger machine. In the [editor example](../examples/editor-react.tsx), the parent [shares a draft across writing and preview](composition.md#share-a-child-across-states). It supplies the save task through `children: { draft: { tasks: draftWork(id) } }`. Read `view.children.draft` once the child is running. It is absent during server rendering, before mount and while the editor is closed.

For a Vue save indicator, select the optional child inside `computed`. The indicator clears when the request ends or the editor closes.

```ts
import * as f from "@understudy-build/fsm"
import { computed, type ComputedRef } from "vue"

import { editor } from "./editor.js"

export function queuedDraft(view: ComputedRef<f.ViewOf<typeof editor>>) {
  return computed(() => f.select(view.value.children.draft, "saving")?.data.queued)
}
```

A child update also updates the parent view. Keyed children expose a `ReadonlyMap` of views. For [parallel regions](composition.md#run-regions-that-share-events), `children.<region>` is always defined while the parallel state is active.

## Adapter lifecycle notes

In React, changing a callback prop such as `save` affects the next task. A request already in flight keeps running. The same rule applies to inline `watch`, `onOutput` and `onError` callbacks. An `f.run` override can come and go between renders. Keep the same set of other tasks and watches for a given `key`.

- **Strict Mode** can subscribe twice in development without duplicating requests. Effects still run twice, so a second send from the same effect can resolve as `"stale"`.
- **Hot reload** can discard React’s memoized actor and start the machine again. To keep your place while editing a screen, [share an actor](#share-an-actor-across-screens) from another file.
- **Early sends** from `useLayoutEffect` or a child’s `useEffect` can precede the subscription. The task starts when `useMachine` subscribes and its promise resolves with the actual outcome.
- **React `<Activity>`** stops work when hidden and restarts it in the parent’s last state when shown. A send made while hidden waits for the tree to become visible and can stay pending if React discards the tree. Drive loading indicators from `view.state`. To keep work running while hidden, [own the actor above the boundary](#share-an-actor-across-screens).
