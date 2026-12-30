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

Coverage cannot tell whether a button sends the right event. [Check the failure and retry](#check-what-a-control-does) in your UI tests. Use [simulation](testing.md#simulate-timing-and-child-trees) to check the workflow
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
The application mounts the client and releases it on shutdown. Calling `client.mount()`
during preparation, even through a known helper, produces a build error.

Install `@tanstack/query-core@^5.108.11` to use `query(client, options)` from
`@understudy-build/fsm/query`. From this repository, run `pnpm demo:dom` and open the printed
file URL. Edit **Budget** and wait for the work preview to update. The home draft stays **Recipes**.

Use `<work.Editor id={id} />` when switching documents should discard a draft. When a save
must continue through navigation, call `const note = work.open(id)` outside rendering.
Mount `<note.Editor />` on any screen and call `note.close()` when the document closes.

From the repository root, run `pnpm demo:relay` to try the full support desk. Each workspace
keeps its drafts and query cache alive as you move between screens.

## Write reactive expressions

Bind resources to `const` declarations in component setup. Keep derived expressions pure.
Use simple props or a props object, explicit JSX attributes and stable string or number keys
on mapped rows. The [search example](../examples/search-dom.tsx) uses `deferred(value)` to
keep the current list visible while the renderer prepares the next one. An expensive synchronous
function still blocks the browser while it runs.

Native handlers batch synchronous changes. Outside a handler, wrap related sends in
`batch(() => { ... })`. An asynchronous continuation starts a separate batch. A handler
keeps the [actions from its original visit](api.md#reject-stale-clicks) across an await.

Declare a handler that reads changing props or machine state before its first use.
A local `function submit() { … }` and a `const submit = () => { … }` capture the same
values. An event dispatched after an update uses the new handler.

Start browser work in a ref after insertion and register cleanup with `onDispose` during
setup. Preparation can be abandoned before the ref runs, so cleanup must tolerate a missing
resource. The renderer currently supports client-side HTML mounting. It has no hydration path.

Refs run once per element. If a ref needs a ticket ID, mount a component with
`<Ticket key={id} id={id} />` and use its stable `id` prop in the ref. Passing a whole
ticket object would let the prop change while the element stays mounted. The compiler
reports captures it can prove within a file. For other cases, the development runtime
names the component and any traced sources behind the changing value.

### Focus a field after validation

The machine decides when to focus. The renderer publishes the committed node through a stable
`ref`. Each rejected submit requests focus, even if the text of the error stays the same.

```tsx
/** @jsxImportSource @understudy-build/fsm/dom */
import * as f from "@understudy-build/fsm"
import { element, machine } from "@understudy-build/fsm/dom"
import { match } from "@understudy-build/fsm/workflow"

type Draft = { text: string; error?: string }
const title = f.resource("title", f.data<{ focus(): void }>)
function validate({ text }: Draft) {
  return text.trim()
    ? ({ kind: "valid", value: text.trim() } as const)
    : ({ kind: "invalid", message: "Enter a title." } as const)
}

const form = f.machine(
  { state: "editing", data: { text: "" } },
  {
    editing: f.on(f.data<Draft>, {
      change: f.stay((_, text: string) => ({ text })),
      submit: match(validate, {
        valid: f.to("saved", (_, { value }) => value),
        invalid: f.stay(({ text }, { message }) => f.start("focus", { text, error: message })),
      }),
      focus: title.call((field) => field.focus(), { when: (draft) => !!draft.error }),
    }),
    saved: f.data<string>,
  },
)

export function Title() {
  const input = element<HTMLInputElement>()
  const view = machine(form, { resources: { title: input } })
  return view.match({
    editing: ({ data, send }) => (
      <form
        onSubmit={(event) => {
          event.preventDefault()
          send.submit()
        }}
      >
        <input
          ref={input}
          aria-label="Title"
          value={data.text}
          aria-invalid={data.error ? "true" : "false"}
          aria-describedby={data.error ? "title-error" : undefined}
          onInput={(event) => send.change(event.currentTarget.value)}
        />
        {data.error && <small id="title-error">{data.error}</small>}
        <button>Save</button>
      </form>
    ),
    saved: ({ data }) => <p>{data}</p>,
  })
}
```

The call runs after the update commits, including the accessible description and controlled input
corrections. The `when` check drops the request if a later edit clears the error in the same batch.
An abandoned render or removed form cannot replay the request.

- Pass `input.map(node => ...)` to `resources` to expose a smaller interface. The renderer keeps the same mapped value for the lifetime of that node.
- For a deferred list, create `const rows = elements<HTMLButtonElement, Results>()`. Bind the container with `lend={rows.of(shown)}` and each button with `lend={rows.at(id)}`. Unlike a stable ref, a binding can change while its element stays mounted.
- Address a row by `{ result, id }`. Give each result its own identity, even when it shares records with an earlier search. A [state-owned run](../examples/rows.ts) waits for that result. Once it commits, the run receives the button or `null` if the row is absent. Leave the state on a new search, Escape or focus moving elsewhere.
- For work that only the view knows about, such as measuring a popover, call `afterCommit()` during setup. It returns a function that runs a callback after the handler's updates, unless the component leaves first.

## Trace a DOM update

In the Save example, add this code after the call to `mount`. Press **Save**, then **Retry**.
Click **Saved** to see where the output came from. Include `vite/client` in your TypeScript
project for the `import.meta.env` types.

```js
if (import.meta.env.DEV) {
  const { inspect } = await import("@understudy-build/fsm/dom/inspect")
  const output = document.querySelector("output")
  if (output) output.addEventListener("click", () => console.log(inspect(output)))
}
```

`inspect(node)` finds bindings on the node and its direct text and comment children. It returns
`undefined` when none are recorded. Select the element that owns a property or text binding.
For a keyed label, inspect the row or its text node.

- `bindings` gives each expression's original TSX file, line, column, component and last result.
  When available, `site.sources` traces local declarations, field paths and possible states.
  Its `resources` describe the inputs when that expression last ran. An unchanged label can still
  show an earlier actor visit. A known `factory` points to the call that supplied the component.
- `commit` describes the root's latest committed work. Compare `bindings[].changed` with
  `bindings[].write` to see when a new value produced the same text. `patches` lists the selected
  controls and `calculations` shows which totals reused, replaced or rebuilt their lines.

A removed component stops its own machine and releases its subscription to a borrowed actor.
Inspect a retained node after disposal to see `stopped` or `released`. Keep reports local to
development because snapshots can contain application data. The production plugin omits tracing.

## Check what a control does

Run the [Save check](../examples/save.check.tsx) with the Vite plugin and a test runner that
provides a DOM. Install the optional test dependency in your application.

```sh
pnpm add -D @testing-library/dom@^10.4.2
```

Copy the example next to your test. Assert that `checkSave().status` equals `"checked"`.
Change Retry's handler to `discard` and rerun. The failing trace clicks Save, rejects
`persist` with `Offline`, then clicks Retry. The rule fails because no new write is pending.

Import `check` and `sample` from `@understudy-build/fsm/check`. Pass the machine to `check`
and render the supplied session with `actor(session)`. Each replay gets a fresh mount.

- List accessible controls in `actions`. Use `sample("Retry")` for a button or
  `sample("Title", { value: "Budget" })` for a text field.
- Supply task results, progress and watch samples for the [simulator](testing.md#simulate-timing-and-child-trees).
  Write `invariants` against the page, snapshot, pending work and last action.
- Supply `exit` to require a path from every explored situation to an acceptable screen using
  controls alone. For example, a checkout can require a way back while the bank is silent.

`broken` includes the shortest failing trace. `crashed` includes the exception and trace.
`limited` means the search was inconclusive. The defaults are `depth: 8` and `maxSchedules: 1000`.
`checked` covers the supplied samples. The search assumes that the same simulator state,
clock, markup and form values give the same future behavior. Use synchronous handlers and
simulated services. Test independent asynchronous work, focus and layout in a browser.

## Measure a collection update

Keep data immutable. For a mapper like `f.stay(before => ({ ...before, qty: before.qty + 1 }))`,
the compiler can skip bindings that read only other fields. Named mappers in imported TypeScript
files work too. A batch that skips a snapshot checks every observed field.

Keep input collections immutable. For a quantity edit such as
`f.stay((before, id: number) => new Map(before).set(id, (before.get(id) ?? 0) + 1))`,
the compiler can identify the changed key. When a mount observed the exact
previous map, it can refresh that row and update an integer subtotal. Copying the map still
takes time proportional to its size. Opaque replacements and skipped snapshots require a scan.
A reorder or inexact sum can require a fresh left-to-right calculation.

Run `pnpm bench:dom` in this repository with Playwright Chromium installed. It exercises
selection and pricing on 1,000 rows and verifies the visible results
in both builds. Compare sparse edits, bulk edits and first mount separately. Maintaining the
index costs time and memory. The `presentation` column measures a separate trusted click from
mouse release to compositor presentation in headless Chromium. The benchmark requires the click
and its presented frame to have matching end timestamps.
