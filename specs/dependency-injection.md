# Dependency injection with component factories

Supply stable services once with `const { Editor, Preview } = documents({ client, store })`,
then pass changing inputs as props, as in `<Editor id={id} />`.

This design keeps the [native renderer's public API](./rendering-framework.md#public-api)
unchanged. Closures carry dependencies. TypeScript checks the arguments at the factory call.
The renderer manages the actors and subscriptions each component creates.

For an application with several teams, [compose features by domain](./application-composition.md).
The shell chooses the account and route. Each domain supplies its own screens with the operations
they need.

## Run two accounts side by side

Both accounts have a document called `notes`. Each editor should update only its own preview,
even though all four components share a single TanStack Query client.

From the repository root, run `pnpm install --frozen-lockfile` and `pnpm demo:dom`. Open the
printed URL for the [notebook](../examples/dom-demo.tsx) with its
[document factory](../examples/auto-save-dom.tsx) and [preview](../examples/draft-preview.tsx).

To try the variations below, save this single-file version as `examples/accounts.tsx`. It reuses
the [autosave machine](../examples/auto-save.ts) and [draft form](../examples/draft-form.tsx).

```tsx
/** @jsxImportSource @understudy-build/fsm/dom */
import { QueryClient } from "@tanstack/query-core"
import type * as f from "@understudy-build/fsm"
import { machine, mount } from "@understudy-build/fsm/dom"
import { query } from "@understudy-build/fsm/query"

import { drafts } from "./auto-save.js"
import { DraftForm } from "./draft-form.js"

type Store = {
  readonly account: string
  read(id: string, signal: AbortSignal): Promise<string>
  write(id: string, options: { text: string; signal: AbortSignal }): Promise<void>
}

type Services = { client: QueryClient; store: Store }
type Props = { id: string }

function documents({ client, store }: Services) {
  function file(id: string) {
    const queryKey = ["draft", store.account, id] as const
    const read = {
      queryKey,
      queryFn: ({ signal }: { signal: AbortSignal }) => store.read(id, signal),
    }
    const save: f.TaskOf<typeof drafts, "save"> = async (text, { signal }) => {
      await store.write(id, { text, signal })
      signal.throwIfAborted()
      client.setQueryData(queryKey, text)
      void client.invalidateQueries({ queryKey, exact: true })
    }
    return { read, save }
  }

  function Editor({ id }: Props) {
    return <Draft key={id} id={id} />
  }

  function Draft({ id }: Props) {
    const doc = file(id)
    const view = machine(drafts, { tasks: { save: doc.save } })
    return <Fields view={view} read={doc.read} />
  }

  type FieldsProps = { view: f.ViewOf<typeof drafts>; read: ReturnType<typeof file>["read"] }

  function Fields({ view, read }: FieldsProps) {
    const saved = query(client, read)
    const draft = view.match({
      idle: () => undefined,
      saved: () => undefined,
      editing: ({ data }) => data.draft,
      saving: ({ data }) => data.queued ?? data.current,
      failed: ({ data }) => data.draft,
    })
    const text = draft ?? saved.data
    const { edit, retry } = view.send
    return (
      <div>
        {saved.isPending && <p>Loading…</p>}
        {saved.isError && <button onClick={() => saved.refetch()}>Retry load</button>}
        {text !== undefined && (
          <DraftForm text={text} status={view.state} onEdit={edit} onRetry={retry} />
        )}
      </div>
    )
  }

  function Preview({ id }: Props) {
    const saved = query(client, file(id).read)
    return <output aria-label="Last saved">{saved.data}</output>
  }

  return { Editor, Preview }
}

function memory(account: string, initial: string): Store {
  const files = new Map([["notes", initial]])
  return {
    account,
    async read(id, signal) {
      signal.throwIfAborted()
      return files.get(id) ?? ""
    },
    async write(id, { text, signal }) {
      signal.throwIfAborted()
      files.set(id, text)
    },
  }
}

const client = new QueryClient()
const work = documents({ client, store: memory("work", "Budget") })
const home = documents({ client, store: memory("home", "Recipes") })

client.mount()
const unmount = mount(document.body, () => (
  <div class="columns">
    <section aria-label="Work">
      <h2>Work</h2>
      <work.Editor id="notes" />
      <work.Preview id="notes" />
    </section>
    <section aria-label="Home">
      <h2>Home</h2>
      <home.Editor id="notes" />
      <home.Preview id="notes" />
    </section>
  </div>
))

export function close() {
  try {
    unmount()
  } finally {
    client.unmount()
  }
}
```

Run `pnpm demo:dom examples/accounts.tsx` and open the printed URL. Change **Budget** to **Forecast**. After
1.5 seconds without another edit, the work preview should show **Forecast**. The home editor
and preview should still show **Recipes**. Reloading resets both stores.

## Decide where a value belongs

| Value                          | Where to supply it                               | What a change means                                                           |
| ------------------------------ | ------------------------------------------------ | ----------------------------------------------------------------------------- |
| Query client and account store | `documents({ client, store })`                   | Call the factory again for a different account.                               |
| Document ID                    | `<Editor id={id} />`                             | Start a new local draft. The preview can follow the new ID in place.          |
| Current text and save status   | `machine(drafts, options)`                       | Update readers of the view within this mount.                                 |
| Workflow shared across screens | `actor(session)`                                 | Subscribe to an existing actor until this reader leaves or switches sessions. |
| Changing external setting      | Capture a store and read it with `source(store)` | Update readers when the store publishes a new snapshot.                       |

Call the factory once per configuration. Two mounts of `work.Editor` share services and retain
independent actors. Moving either editor under another layout preserves its storage choice.
A layout that only arranges children needs no service arguments. A feature that uses only props
can export its component directly.

### Keep reads and writes on the same document

The store binds the account. `file(id)` binds the document. Derive the query key, read function
and save task from those same values. A task already running for one document must never look up
the currently selected document after an `await`.

The two keys in this example protect different invariants.

- `["draft", store.account, id]` identifies the cached server value. With just `["draft", id]`,
  the prototype issued one request and displayed **Budget** in both editors. Keep the store's
  account fixed for its lifetime. Give distinct data sources distinct keys or separate clients.
- `<Draft key={id}>` identifies the local actor and its fixed save task. Switching documents
  discards unsaved local edits. Keep the session outside the editor when users must return to
  unfinished work.

The save task assumes the store can read back a successful write. A cancelled task must skip
publishing results to the cache. Cancellation cannot undo a write the server already accepted.
Concurrent writers need a revision or conflict policy. The editor uses `??` so an empty local
draft survives a background refresh.

### Override one implementation

To exercise a failed write, replace the `work` declaration with this factory call. Use a distinct
account for the fixture so a successful read from another store cannot mask a failure.

```ts
const work = documents({
  client,
  store: {
    ...memory("offline", "Budget"),
    async write() {
      throw new Error("Offline")
    },
  },
})
```

An edit should stay visible after the write fails. The preview keeps the last confirmed value.
**Retry save** runs the same task again. The home editor can still save.

### Split a feature across modules

Keep `documents` as the function the application calls. Extract a factory when a group of
components needs its own dependencies. The consuming module declares its input type.

```text
documents({ client, store })
├── editor({ client, file })   → Editor  → Draft → Fields
└── preview({ client, read })  → Preview
```

Here `read(id)` returns `file(id).read`. Pass `preview({ client, read })` a new object with just
those fields. TypeScript allows objects with extra properties, so narrowing the parameter type
alone would still pass the original object at runtime. The preview has no storage write method.
The store remains responsible for authorization.

For a new requirement, change the consumer's input type first. If the domain already owns the
operation, supply it at the factory call. An operation shared by several domains belongs at
their nearest common owner. For example, [closing a ticket](./application-composition.md#coordinate-delivery-and-closing-a-ticket)
needs a way to flush pending replies. It can borrow that operation without owning the outbox.

## Keep a session across screens

Use a session when a second screen must see unsaved changes or a draft must survive navigation.
The owner must outlive every screen that needs the session. In this example the page owns
the actor and the editor can disappear. If the page itself can disappear during a save, move
`open` and `close` to the [account or workflow owner](./application-composition.md#assign-an-owner-to-every-resource).

Start from the original demo. Change `import type * as f` to `import * as f`. Add `actor` to the
import from `@understudy-build/fsm/dom`. Inside `documents`, replace `return { Editor, Preview }`
with the following code.

```tsx
function open(id: string) {
  const doc = file(id)
  const session = f.actor(drafts, { tasks: { save: doc.save } })

  function Editor() {
    const view = actor(session)
    return <Fields view={view} read={doc.read} />
  }

  function Status() {
    const view = actor(session)
    return <output aria-label="Session">{view.state}</output>
  }

  return { Editor, Status, close: session.stop }
}

return { Editor, Preview, open }
```

Replace everything from `const home =` to the end of the demo with this page. Open the document
once, outside rendering. A separate machine controls whether the editor is visible.

```tsx
const panel = f.machine("visible", {
  visible: { hide: "hidden" },
  hidden: { show: "visible" },
})

client.mount()
const note = work.open("notes")

function Page() {
  const view = machine(panel)
  const { hide, show } = view.send
  return (
    <section>
      <note.Status />
      {hide && <button onClick={hide}>Hide editor</button>}
      {show && <button onClick={show}>Show editor</button>}
      {view.state === "visible" && <note.Editor />}
    </section>
  )
}

const unmount = mount(document.body, () => <Page />)

export function close() {
  try {
    unmount()
  } finally {
    try {
      note.close()
    } finally {
      client.unmount()
    }
  }
}
```

Run `pnpm demo:dom examples/accounts.tsx` again. Edit the text and press **Hide editor** before the debounce timer
expires. Hiding the editor releases its query observer. The actor keeps the timer and draft.
When the status reaches **saved**, press **Show editor** to read the same session. Calling
`note.close()` ends the workflow and makes any remaining [captured sends stale](../docs/api.md#reject-stale-clicks).
The application owns the query client across all documents.

## Renderer contract

- **Creation.** Calling `documents` only constructs functions. Rendering can be interrupted or
  abandoned. Start resources at application startup, in an explicit operation such as `open`,
  or through the renderer's [activation phase](./rendering-framework.md#prepare-and-commit).
  If opening can fail asynchronously, model opening, ready, failure and retry in the owner machine.
  If startup fails, the owner releases resources it already acquired in reverse order.
- **Identity.** The compiler may share generated code across factory calls. Preserve each call's
  captured references and each mount's actor, observers and handlers. Two instances with the
  same TypeScript type remain distinct for [state coverage](./rendering-framework.md#check-each-actor-binding-at-build-time).
- **Updates.** A stable reference can point to changing data. Read that data through `actor`,
  `source` or `query`. A closure alone creates no subscription. Bind callbacks to the values
  and actor visit that produced them, including across an `await`.
- **Diagnostics.** TypeScript checks missing and incompatible service arguments at factory calls.
  The [compiler](./rendering-framework.md#compile-component-factories-and-lazy-routes)
  follows direct and imported helpers called during preparation. It reports a known
  `QueryClient.mount()` at the preparation call and identifies the original operation. Startup,
  event handlers and disposal callbacks have separate lifetimes. The
  [development inspector](./rendering-framework.md#explain-a-commit) follows delegated factories
  and named returns. It leaves the supplier unknown if unrelated calls return the same component.

## Acceptance criteria

| Exercise                                                           | Required result                                                                              |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Omit `store` or supply a `write` function requiring `text: number` | Type checking fails at composition.                                                          |
| Mount both accounts with the same ID and a shared client           | Four observers share two concurrent reads. Edits and invalidation stay within their account. |
| Refresh an empty local draft or fail a save                        | The draft survives. A failed write offers retry and leaves the preview unchanged.            |
| Switch from A to B during a write to A                             | B gets a fresh local actor. A late reply cannot change B. The preview can keep its DOM node. |
| Hide and remount a borrowed editor during debounce                 | The status follows one actor and the write runs once. Closing the document stops the actor.  |
| Abandon a prepared subtree                                         | It starts no tasks or fetches and leaves the committed readers intact.                       |
| Extract both components into separate modules                      | The same interactions pass. Unmounting every reader leaves zero query observers.             |
| Require an existing account operation in one lazy screen           | The error and fix stay at the domain's factory call. Other screens remain unchanged.         |

The tradeoff is explicit assembly. An independently loaded plugin needs its dependencies at its
entry point. Start by binding shared tools such as formatting and localization in a UI factory.
Pass a changing locale through `source`. Reconsider a compiler-managed environment if unrelated
factories still have to forward the same services. The initial renderer adds no provider syntax,
dependency registry or runtime lookup.
