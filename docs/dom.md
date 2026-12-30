# Render a machine with native TSX

The Vite plugin compiles TSX to DOM updates and reports states your screen leaves unhandled.

```sh
pnpm add @understudy-build/fsm
pnpm add -D vite@^8.4.6 tsrs@^7.1.0
```

Add the plugin to `vite.config.mjs`.

```js
import { fsm } from "@understudy-build/fsm/vite"
import { defineConfig } from "vite"

export default defineConfig({ plugins: [fsm()] })
```

Set `"jsx": "react-jsx"` in your TypeScript configuration. In a native app, also set
`"jsxImportSource": "@understudy-build/fsm/dom"`. When mixing renderers, use the pragma below
in each native file. Keep type checking the original TSX.

## Save and retry

Load `/save.tsx` from your page with a module script.
The first write fails so you can test the recovery path.

```tsx
// save.tsx
/** @jsxImportSource @understudy-build/fsm/dom */
import * as f from "@understudy-build/fsm"
import { machine, mount } from "@understudy-build/fsm/dom"

const save = f.machine("idle", {
  idle: { submit: "saving" },
  saving: { persist: f.task({ done: "saved", fail: "failed" }) },
  failed: { retry: "saving" },
  saved: {},
})

let attempts = 0
async function persist() {
  if (++attempts === 1) throw new Error("Offline")
}

function Save() {
  const view = machine(save, { tasks: { persist } })
  const { submit, retry } = view.send
  return (
    <section>
      {submit && <button onClick={submit}>Save</button>}
      {retry && <button onClick={retry}>Retry</button>}
      <output>{view.state === "saving" ? "Saving…" : view.state === "saved" ? "Saved" : ""}</output>
    </section>
  )
}

export const close = mount(document.body, () => <Save />)
```

Run `pnpm exec vite`. Press **Save**, then **Retry**. The output changes to **Saved** without
replacing the output element. Call `close()` when leaving the page to remove the nodes and stop
the actor.

Try deleting the Retry button. The build fails at the binding with
`Save does not handle "failed".` The plugin checks each view separately. It follows state tests,
action guards, match arms and views passed to imported components. When a view reaches code the
plugin cannot inspect, it can warn that coverage is incomplete. To omit a state deliberately,
put `// fsm-ignore failed` immediately above the binding. Unknown or redundant names fail the build.

Coverage cannot tell whether a button sends the right event. Exercise the failure and retry in
your UI tests. Use [simulation](testing.md#simulate-timing-and-child-trees) to check the workflow
independently.

## Choose a lifetime

- `machine(model, options)` creates an actor for this mount. Give a component a new `key` to
  replace its actor and fixed services. A direct binding such as `onClick={retry}` sends no
  payload. Use an event handler when you need the native event.
- `actor(session)` subscribes to an existing actor. A disappearing screen releases its
  subscription. The code that created the session decides when to stop it.
- `source(store)` subscribes to a value outside the machine. Return the same value from
  `get()` until it changes. Return a cleanup function from `subscribe(notify)`.

For a shared service, call a factory once per account and pass changing values as props.
In the [notebook](../examples/dom-demo.tsx), two calls to
[`documents({ client, store })`](../examples/auto-save-dom.tsx) share a query client.
Both accounts use the ID `notes`. The account in the query key keeps their reads and saves
separate. Each editor and [preview](../examples/draft-preview.tsx) owns one observer.
The application mounts the client and releases it on shutdown.

Install `@tanstack/query-core@^5.108.11` to use `query(client, options)` from
`@understudy-build/fsm/query`. From this repository, run `pnpm demo:dom` and open the printed
file URL. Edit **Budget** and wait for the work preview to update. The home draft stays **Recipes**.

Use `<work.Editor id={id} />` when switching documents should discard a draft. When a save
must continue through navigation, call `const note = work.open(id)` outside rendering.
Mount `<note.Editor />` on any screen and call `note.close()` when the document closes.

## Write reactive expressions

Bind resources to `const` declarations in component setup. Keep derived expressions pure.
Use simple props or a props object, explicit JSX attributes and stable string or number keys
on mapped rows. The [search example](../examples/search-dom.tsx) uses `deferred(value)` to
keep the current list visible while the renderer prepares the next one. An expensive synchronous
function still blocks the browser while it runs.

Native handlers batch synchronous changes. Outside a handler, wrap related sends in
`batch(() => { ... })`. An asynchronous continuation starts a separate batch. A handler
keeps the [actions from its original visit](api.md#reject-stale-clicks) across an await.

Start browser work in a ref after insertion and register cleanup with `onDispose` during
setup. Preparation can be abandoned before the ref runs, so cleanup must tolerate a missing
resource. The renderer currently supports client-side HTML mounting. It has no hydration path.
