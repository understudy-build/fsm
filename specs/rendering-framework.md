# Native rendering for FSM

The renderer compiles ordinary TSX into targeted DOM updates and reports machine states that a
screen forgets to handle.

The [implementation guide](../docs/dom.md) covers the Vite compiler, native runtime and optional
Query adapter. It also shows how to [inspect an update](../docs/dom.md#trace-a-dom-update)
and [check a screen](../docs/dom.md#check-what-a-control-does) against simulated work.

## Run a save and retry

Run `pnpm install --frozen-lockfile` from the repository root. Save this entry point as
`examples/save.tsx`. The simulated service rejects the first write so you can test retry.

```tsx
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
    <section aria-label="Draft">
      <h1>Riverbank</h1>
      {submit && <button onClick={submit}>Save</button>}
      {retry && <button onClick={retry}>Retry</button>}
      <output>{view.state === "saving" ? "Saving…" : view.state === "saved" ? "Saved" : ""}</output>
    </section>
  )
}

export const dispose = mount(document.body, () => <Save />)
```

Run `pnpm demo:dom examples/save.tsx` and open the printed file URL. Press **Save**, then **Retry**.
The heading and output stay mounted. The second attempt ends with **Saved**. Calling
`demo.dispose()` removes the view and stops its actor.

## Configure the compiler

One [Vite plugin](../src/vite.ts) compiles native views and checks state coverage in development
and production. Oxc parses TSX and tsrs resolves symbols and types.

```ts
// vite.config.ts
import { fsm } from "@understudy-build/fsm/vite"
import { defineConfig } from "vite"

export default defineConfig({ plugins: [fsm()] })
```

Set `jsx` to `"react-jsx"` and `jsxImportSource` to `"@understudy-build/fsm/dom"` in the application's
TypeScript configuration. In a mixed project, use the per-file pragma from the example instead.
Only compile modules that target the native JSX runtime. Type-check the original TSX and map
diagnostics back to it.

## Choose who owns the work

Use `machine(model, options)` for work that ends with the component. Use `actor(session)` when the
work must survive navigation or appear in several places. Both return the existing
[typed view](../docs/api.md#narrow-a-live-view). A direct event binding such as
`onClick={retry}` sends no payload. Use a native handler to construct a payload from the event.

For work that can finish with no screen mounted, [choose an owner outside the route](./application-composition.md#assign-an-owner-to-every-resource).
For example, an account's outbox owns a reply until delivery or cancellation. The inbox and
the delivery report can each release their subscriptions without ending the undo window.

### Keep a draft through a background refresh

This component borrows a document session. Save it beside the [autosave machine](../examples/auto-save.ts).
The application supplies a session for the same document and a mounted `QueryClient` dedicated to
one account. To share a client across accounts, include the account in each cache key as shown in
[Dependency injection with component factories](./dependency-injection.md). The optional
`@understudy-build/fsm/query` adapter uses `@tanstack/query-core`.

```tsx
/** @jsxImportSource @understudy-build/fsm/dom */
import type { QueryClient } from "@tanstack/query-core"
import type * as f from "@understudy-build/fsm"
import { actor } from "@understudy-build/fsm/dom"
import { query } from "@understudy-build/fsm/query"

import type { drafts } from "./auto-save.js"

type Props = { client: QueryClient; id: string; session: f.ActorOf<typeof drafts> }

export function Editor({ client, id, session }: Props) {
  const view = actor(session)
  const saved = query(client, {
    queryKey: ["documents", id] as const,
    async queryFn({ signal }) {
      const response = await fetch(`/api/documents/${encodeURIComponent(id)}/draft`, { signal })
      if (!response.ok) throw new Error("Cannot load draft")
      return response.text()
    },
  })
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
    <section aria-label="Editor">
      {saved.isPending && <p>Loading document…</p>}
      {saved.isError && <button onClick={() => saved.refetch()}>Retry load</button>}
      {text !== undefined && (
        <textarea
          aria-label="Draft"
          value={text}
          onInput={(event) => edit({ draft: event.currentTarget.value })}
        />
      )}
      {view.state === "saving" && <output>Saving…</output>}
      {retry && <button onClick={retry}>Retry save</button>}
    </section>
  )
}
```

An empty draft is an edit. Using `??` keeps it visible even if a refetch returns the old text.
The actor owns debounce, the in-flight write, the latest queued edit and retry. After a successful
write, its task must update the document cache with the confirmed text before returning, then
invalidate that key to fetch the server's canonical value. An older response must never replace a
newer local edit. Concurrent writers require a server revision or conflict policy.

Each mounted reader owns one observer. An editor and preview sharing a client and key share an
in-flight request. Removing one releases its observer. Query decides when to cancel the request.
Changing options updates the observer in place. Changing clients switches caches. Only the
application mounts and unmounts the client.

### Keep input responsive during list updates

```tsx
/** @jsxImportSource @understudy-build/fsm/dom */
import { deferred, source, type Source } from "@understudy-build/fsm/dom"

type Product = { id: string; name: string }
type Props = {
  input: Source<string>
  products: readonly Product[]
  prices: ReadonlyMap<string, number>
}

function price(cents: number | undefined) {
  return cents === undefined ? "Price unavailable" : `${cents} cents`
}

export function Catalog({ input, products, prices }: Props) {
  const text = source(input)
  const filter = deferred(text)
  const matches = products.filter((product) => product.name.includes(filter))

  return (
    <ul aria-label="Products" aria-busy={filter !== text}>
      {matches.map((product) => (
        <li key={product.id}>
          {product.name} · {price(prices.get(product.id))}
        </li>
      ))}
    </ul>
  )
}
```

Defer the input to an expensive calculation. Passing the result of `filter()` to `deferred` would
run the filter on the urgent path. Keep typing, cancellation and permission checks synchronous.
The first render reads the current value. Later renders can keep the last complete list visible
while preparing its replacement.

The list key identifies a row. A price lookup identifies a dependency. When the renderer knows
which price changed, it can update one label without filtering the catalog or rebuilding the row
index. Reordering products moves retained rows with their DOM nodes, focus and local actors intact.

## Public API

Keep the core independent of the DOM, Vite and TanStack Query. Reuse the
[actor bindings](../src/binding.ts) so native views and existing adapters agree on child updates,
startup and disposal. All entries below belong to `@understudy-build/fsm/dom` except `query`.

| Call                                                        | Lifetime and default behavior                                                                                                 |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `mount(root, render)`                                       | Create one independently committed root. Return a function that disposes it.                                                  |
| `machine(model, options)`                                   | Create one actor per mount. Omit options when the model needs no services. Use a new component key to restart it.             |
| `actor(session)`                                            | Follow the supplied actor and its children. Switching sessions releases only the old subscriptions.                           |
| `source(store)`                                             | Read `get()` and subscribe with `subscribe(notify)`. Repeated reads must be identical by `Object.is` until the store changes. |
| `query(client, options)` from `@understudy-build/fsm/query` | Read a query result and follow changes to the key, options or client.                                                         |
| `deferred(value)`                                           | Allow later values to wait while an expensive region prepares. Other values stay synchronous.                                 |
| `batch(work)`                                               | Group synchronous DOM updates outside a native event handler. A returned promise ends the batch before the continuation.      |
| `afterCommit()`                                             | Get a component-owned function to schedule a callback after the current batch updates the DOM.                                |
| `onDispose(cleanup)`                                        | Release a browser resource with its owner, including when preparation is abandoned.                                           |

Use ordinary functions for components and pure synchronous `const` expressions for derived values.
The initial API omits `component()` and `select()`. The compiler can share calculations without
requiring authors to mark them. Tasks and watches own workflow effects. A DOM ref runs after
insertion and can initialize a browser widget.

## Compiler design

Use Oxc for TSX syntax and transformation and tsrs for TypeScript symbols and types. Resolve imports
and aliases by symbol. Preserve narrowing through `if`, early returns, `switch`, JSX conditions and
[exhaustive matches](../docs/reference/matching.md). Analyze machine definitions without executing
application components, mappers or services at build time.

```mermaid
flowchart LR
  TSX -->|resolve reads| Graph["Application graph"]
  Machines -->|trace writes| Graph
  Graph -->|check states| Coverage["Coverage by binding"]
  Graph -.->|missing state| Diagnostic["Build error"]
  Graph -->|plan updates| Module["Native DOM module"]
  Graph -->|map to source| Inspector["Development inspector"]
```

Build one dependency graph per entry. Record each actor's origin, possible states, public actions
and known transition writes. Connect source reads through derived values to text, properties,
listeners, branches and keyed rows. Each binding carries its owner, active states and source
location. Analyze independent actors separately to avoid enumerating every combination of states.

Coverage and code generation use the same [control-flow rules](../src/compiler/flow.ts).
An early return or throw ends a path. Falling through a case reaches the next label. An
unlabelled `break` jumps past the nearest switch. When a reactive guard moves a jump into
a callback, the compiler emits a function at the destination and calls it from the callback.
This keeps a shared fallback in its original scope even if a nested block shadows a name.

### Compile component factories and lazy routes

Follow [component factories](./dependency-injection.md#split-a-feature-across-modules) through
imports, return values and property access such as `work.Editor`. Share generated instructions
across calls. Preserve the identity of each captured service, including intentional sharing.
Each mount owns its DOM nodes, calculation results, handlers and subscriptions. Two mounts can
read the same query cache while owning separate observers.

A component with complex control flow can reevaluate its pure expressions while retaining its
owner. Extracting a child must preserve the behavior of the inline version.

Track dynamic imports as lazy edges in the graph. Analyze statically resolvable targets without
turning them into eager imports. Loading a module once must still allow its factory to run with
different accounts. If the target or its captures are opaque, preserve the original call,
use conservative updates and report any unproven coverage as unknown.

When a module changes in development, follow its importers back to the entries that check it,
including type imports and unopened lazy routes. Recheck those screens. If the set of indexed
writes changes, refresh the module that defines the mapper too. An unrelated screen should keep
its compiled result. Rebuild the graph when the edit could affect the whole project, such as
a change to a global declaration.

Flag known resource starts during preparation, such as a TanStack Query client's `mount()` in
a component body. Identify the operation by its symbol and point to the source expression.
The same call in application startup is valid.

### Compile control states to patches

Represent each view as a template for initial construction, indexed bindings for dynamic positions
and a list of binding indices for each known transition. The plan for `Save` contains these
patches.

| Transition        | Changes to the mounted view                                        |
| ----------------- | ------------------------------------------------------------------ |
| `idle → saving`   | Remove Save and set the output to “Saving…”.                       |
| `saving → failed` | Clear the output and insert Retry with the current visit's action. |
| `failed → saving` | Remove Retry and set the output to “Saving…”.                      |
| `saving → saved`  | Change the output text to “Saved”.                                 |

Keep empty JSX positions stable so inserting Retry never moves the output to a different binding.
Deduplicate identical patches. Emit direct JavaScript for small views and compact tables with
shared operations when they reduce the whole bundle, including the interpreter. Both encodings
stage changes through the same transaction. The inspector can display either as a patch.

The [planner](../src/compiler/patch.ts) compares direct readers, one ordered pass and an index
over pairs of observed output rows. The index stores one triangle because both directions change
the same bindings. It shares identical lists and uses single-byte IDs when the table and its decoder
together cost less than the literal indices.

The estimate charges the patch helper once per module and weighs the generated code against
selector work skipped over 16 updates, giving each pair of rows equal weight. Actual traffic and
minification can differ. The planner stops building an index above 32 distinct rows or 4,096
state-selector pairs. Guards beyond one 32-bit availability mask use ordinary readers.
Unknown states or unexpected actions force synchronization.

### Choose the work for each update

State names alone cannot determine what changed. Two events can reach the same state and write
different fields. Treat any inferred field or key change as a hint that must match the exact
previous and next snapshots observed by this mount.

| Evidence available to the compiler                      | Work to prepare                                                                          |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Static subtree                                          | Create it once from a shared template.                                                   |
| Few immutable inputs                                    | Compare fields with `Object.is` and skip unchanged calculations.                         |
| Many bindings and a proven narrow write                 | Visit only dependent bindings, once each, in dependency order.                           |
| Most fields change together                             | Read the affected values in one ordered pass before writing any of them.                 |
| Conditional expression                                  | Track the active inputs. Switch subscriptions even if both branches return equal values. |
| One known collection edit                               | Update readers of that key if membership, order and other inputs allow it.               |
| Unknown mapper, opaque dependency or incomplete history | Recompute the affected region from its current sources.                                  |

On mount, synchronize from the current snapshot. After a batch, automatic transition chain or
interrupted update, fall back to full synchronization of the region whenever the plan cannot
account for every change. Preserve retained DOM nodes during that pass.

The optimizer may share membership indexes and maintain counts, sums or invoice lines incrementally.
For example, a quantity edit can update one line and the subtotal, then recompute the delivery
threshold. Fall back to the original calculation when an edit changes ordering, escapes analysis
or would change arithmetic results. Floating-point addition can depend on iteration order.

The [entry graph](../src/compiler/graph.ts) follows static imports, re-exports and literal dynamic
imports. It connects a mounted model to inline and named `stay` and `to` mappers in native TSX or
imported TypeScript. For reads such as `view.data.price`, the [planner](../src/compiler/bindings.ts)
adds a field index when a known spread copy can skip at least 15 distinct fields or 30 reads
in the binding's own function. Smaller forms use direct readers to avoid paying for the index.
The first copy checks every observed field because
spreading an arbitrary object can drop inherited properties. Later copies can narrow the update
when the previous object is a known literal result and matches this mount's committed input.

A fresh Map or Set copy can carry a single-key edit for a set, add, delete or toggle. Counts and
integer sums prepared together can share a membership index for the same immutable array and
key path. Each calculation keeps its own inputs and contributions. Duplicate keys, gaps in
history, changes in order and inexact arithmetic require a scan or a fresh fold.

Nested inert HTML can include literal `class`, `role`, `data-*` and `aria-*` attributes.
Each mount clones a private original. Refs, listeners, custom elements and other property writes
keep their normal lifecycle.

Use conservative evaluation across unknown module boundaries. Reject syntax that would silently
lose a reactive read or a resource lifetime, with a diagnostic at the original expression.
Developers should need neither profiling data nor a choice of optimization mode.

## Runtime guarantees

### Separate DOM identity, visit and snapshot

The JSX position and key determine what stays mounted. The actor visit determines whether a send
is valid. The snapshot determines whether prepared work is current.

| Change                            | DOM and resources                                                          | Actions and data                                                                  |
| --------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `f.stay()` updates data           | Keep the active subtree and its work.                                      | Keep the visit. Reevaluate readers of changed data.                               |
| `f.to()` re-enters the same state | Preserve retained nodes, focus and selection.                              | Renew actions. A send captured before re-entry returns `stale`.                   |
| A borrowed session changes        | Preserve the component and its local actors.                               | Follow the new session. Captured sends still target the original actor and visit. |
| A keyed row moves                 | Move its entire range, including fragments.                                | Update props independently of the row's local actor.                              |
| A key disappears or changes       | Dispose the previous subtree. Reusing the key later creates a fresh owner. | Stop owned actors and release borrowed subscriptions.                             |

In the [autosave machine](../examples/auto-save.ts), typing during `editing` restarts the debounce
timer by re-entering that state. Typing during `saving` stays in the visit, keeps the write alive
and replaces the queued draft. Neither operation should replace the textarea.

Install one native listener per event binding. Publish its new callback at commit. Rows that capture only the actor's actions share a reader for the visit. A data edit in
the same visit leaves their callbacks intact. An asynchronous handler keeps the values it captured across an `await`, including its
[visit-bound sends](../docs/api.md#reject-stale-clicks).

**Controlled fields need a check even without a notification.** If the browser clears a title and
the actor refuses the edit, the actor still holds the old text. After the handler's batch, compare
the live property with the accepted value and restore it if necessary. Skip equal writes to avoid
resetting the caret. Preserve the typed refusal reason for the application.

### Prepare and commit

1. **Invalidate.** Actors and caches advance immediately. Batch synchronous changes from a native
   event and queue affected bindings once per root.
2. **Prepare.** Read consistent snapshots, evaluate producers before consumers and build new nodes
   off-document. Stage changes to existing nodes, callbacks and subscriptions.
3. **Validate.** Recheck source versions and ownership. Discard stale work and retry from current
   inputs if the owner still exists.
4. **Commit.** Apply staged changes without yielding. Release departing owners before starting
   replacements. Queue changes triggered during commit for the next pass.
5. **Activate.** Run refs in registration order, then connect external subscriptions and start
   owned work. Recheck sources on connection so a synchronous update cannot get lost.

Handlers and refs can use the function returned by `afterCommit()` to read the DOM once
the batch settles, including controlled field corrections. Skip callbacks whose owner left
or whose preparation failed. A callback registered during preparation belongs to that
candidate and cannot run if the renderer discards it. A synchronous batch can finish while a
separate `deferred` region still has work to do.

Failed preparation leaves the last committed DOM, listeners and subscriptions usable. Report the
error and retry affected bindings together on their next change. Discarded work must never start
tasks, watches or query fetches. Cleanup runs once in reverse registration order and continues
after a failure. The renderer cannot roll back actor transitions, external effects or errors during
DOM writes, refs or startup.

An asynchronous route import happens before the renderer receives the new page. The
[navigation owner](./application-composition.md#load-domains-and-screens-independently) must
discard stale results and errors before calling `mount`. Calling the previous root's disposer
ends its lifetime. A failed mount cannot restore a root the application already disposed.

### Reconcile and interrupt large lists

Require stable, unique string or number keys within each list. Reject duplicates before publishing
changes. When key order is unchanged, reuse the index and update only changed rows. A replacement
array still requires a key scan unless the compiler can prove the edit. For reorders, preserve a
longest increasing subsequence of retained positions to minimize moves. Assemble adjacent new rows
in a detached fragment.

Deferred preparation can yield between bindings, key checks and rows. An independent playback
update can commit while search results are paused. Restart paused work when an urgent update
changes an input it read or touches the same binding. Removing the owner cancels pending work.
A long JavaScript calculation or DOM commit still blocks the main thread.

## Verification

### Check each actor binding at build time

TypeScript checks action names, payloads, required tasks and state-specific data. The plugin checks
whether the parts of a screen **together** handle every state. Enable this check by default. In
`Save`, `submit` identifies `idle`, `retry` identifies `failed`, and the output tests identify the two
remaining states. Deleting the Retry button should produce this diagnostic.

```text
Save does not handle "failed".
  idle      Save button
  saving    Output text
  failed    Missing
  saved     Output text
```

Track each `machine()` or `actor()` binding by its origin. Follow aliases, props and imported
children that receive that view. Combine evidence only for a proven shared origin within the
same screen. In a `switch`, pass only the states that can reach each case, including fallthrough.
A `break` continues after the switch. A return or throw ends that path. A retry button on a different route cannot satisfy the current screen's obligation,
even when both borrow the same actor. Two document sessions can have identical types while
only one offers a retry button.

| Result  | Build behavior                                                                                                                                  |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Handled | A state test, action guard, match arm or exhaustive lookup accounts for the state. A fallback can account for a single remaining state.         |
| Missing | Fail the build and show the source location. In development, show the same diagnostic on save.                                                  |
| Unknown | Report where analysis stopped, such as a view passed to an opaque library. Keep the conservative render path and report coverage as incomplete. |

For intentional omissions, allow `// fsm-ignore failed` immediately above the binding. Reject
unknown or redundant names. An explicit omission stays visible in the report. Use `view.match`
without `otherwise` when one particular label or panel must cover every state independently.

### Check behavior separately

State coverage cannot tell whether Retry sends the right event. Optional `*.check.tsx` files use
`check` and `sample` from `@understudy-build/fsm/check`. Mount the real native
view, operate its accessible controls and use the [FSM simulator](../docs/testing.md#simulate-timing-and-child-trees)
to vary time and task outcomes. Keep this tooling out of production bundles.

For the [Save check](../examples/save.check.tsx), supply a failed write and a successful write.
After failure, require a visible Retry button. Pressing it must start another write.
Report the shortest failing sequence,
including service replies. For a checkout, an exit rule can require a way back to review even if
the bank never replies. A simulated bank response cannot count as a user action.

Write rules independently of the JSX. A limit reached during exploration is inconclusive. A pass
covers the supplied data and schedules. Use browser tests for focus, hit testing and layout.

### Explain a commit

In development, `inspect(node)` from `@understudy-build/fsm/dom/inspect` connects a binding
to the original TSX, component and actor visit. Each binding records the inputs that produced
its displayed value, including optimized text and label rows. Static source paths show the
declarations and possible states behind a binding. Runtime inputs show which sources it read. The root keeps the latest committed evaluations, changes, writes, control
patches and aggregate decisions. A failed preparation leaves the previous report intact.

For a captured dependency, show the supplying factory call, the component that observes it
and the resource owner when known. Distinguish an observer leaving from an actor stopping.
If ownership lies outside the analyzed code, label it external. Keep this metadata out of
the production runtime.

## Implementation plan

Use the native renderer as the base. Have the compiler generate preparation code so every
optimization shares the same commit, disposal and failure behavior. The first release targets
client-side mounting. Server rendering and hydration need separate contracts for transferring
actor state and attaching to existing nodes.

| Slice                               | Acceptance test                                                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Native compilation and coverage  | Compile a counter, `Save` and autosave with the Vite plugin. Removing Retry fails the build even when another session handles failure. A refused edit restores the input. |
| 2. Composition and ownership        | Extract a child into another module. Preserve narrowing, input selection and local actors. Keep two factory calls isolated. Re-entry makes captured sends stale.          |
| 3. Query and transactions           | Share a request between editor and preview. Preserve an empty draft through a refetch. Abandoning a replacement starts no work.                                           |
| 4. Transition and collection plans  | Toggle a Fieldnotes row without refiltering. Edit one Roastery quantity and update the line and dependent totals. Reordering retains row identity.                        |
| 5. Interruptible preparation        | Replace 30,000 search results while typing and playing video. Publish only current results and let unrelated playback updates proceed.                                    |
| 6. Inspection and behavioral checks | Trace a text write to its source and a borrowed service to its owner. Reproduce a miswired Retry control and a checkout with no exit.                                     |

Run the [application composition checks](./application-composition.md#run-the-application-checks)
against a split production build. Delay a route import and navigate elsewhere. A late success
or failure must leave the new page intact. Repeat after shutdown and verify that no page mounts.
Verify that the initial bundle excludes unopened screens and that coverage still checks their
statically resolvable bindings.

Run the same interactions against conservative and optimized builds. Compare visible output,
enabled controls, node identity, focus, selection, task starts and cleanup. Exercise both source
and packed imports, positive and negative types, and production bundles with and without Query.
Check sparse and dense edits, cold mount, retained memory, build time, gzip size and input-to-paint
latency separately.

Run `pnpm exec vitest run tests/control.test.ts tests/properties/equivalence.test.ts` to check
[nested guards and switches](../tests/control.tsx) and replay generated edits in a
[notebook](../tests/properties/notebook.tsx). A plain model predicts the selection, title and
save requests independently of both builds. The test checks each step in Happy DOM, including
row identity, focus, selection, retries and cancellation on unmount.

Run `pnpm bench:dom` for the [matched Chromium workloads](../benchmarks/dom.mjs). Each build
runs two 1,000-row screens and editable forms with 2 and 128 lines. The forms import their
screen and model from separate modules. The benchmark reports the median of three trials, including
the JavaScript heap delta after disposal and garbage collection. A separate trusted click measures
the interval from mouse release to the frame reported by Chromium's compositor. A sample requires
matching event and frame timestamps. This measures presentation in a headless browser.
Use timings to investigate tradeoffs. CI runs `pnpm bench:size` to enforce the
[gzip budgets](../benchmarks/size.mjs) and check which helpers the compiler selected.

Run `pnpm test:browser` with the Playwright browsers installed. The search check plays a local
canvas stream in a video element while replacing 30,000 mounted results. A presented frame must
advance before the new list commits, and the abandoned search must never appear.

### Evidence and scope

| Experiment                    | Reuse                                                                                           | Constraint                                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Native DOM, `46b5ebb`         | Ownership, staged writes, selective interruption, keyed lists and Query observers               | Adopt the runtime and replace the Babel transform.                                              |
| Fieldnotes, `4c68c9e`         | Oxc and tsrs analysis, shared computations, automatic plan selection and application benchmarks | Keep specializations equivalent to conservative evaluation.                                     |
| Transition patch prototype    | Indexed patches, minimal row moves and controlled input recovery                                | Keep patch data internal. Avoid a mandatory interpreter and explicit field or list helpers.     |
| React state checker prototype | Coverage across JSX and optional exploration of rendered controls                               | Resolve native imports by symbol. Avoid React internals and grouping actors by TypeScript type. |

The Fieldnotes report at `03868cd` measured 14,380 gzip bytes for the compiled app and 14,360 for
handwritten DOM. Both took 0.53 ms for 100 selection changes in a 500-row table. Solid and Svelte
handled draft edits faster. The Roastery order timings converged once the benchmark forced layout.
Use these workloads to test the combined framework before making performance claims.

Defer automatic replacement of native maps with persistent maps. The follow-up experiment reduced
1,024 edits to a private 10,000-entry order from 454 ms to 17 ms while another actor was public.
Publishing both actors erased the gain. Proving which maps stayed private already accounted for
about 41% of the baseline compiler source. Revisit this optimization if a target application spends
most of its update time copying large private maps.

Keep speculative painting and automatic changes to layout out of scope until a complete workflow
shows a benefit after accounting for startup, extra nodes and memory.
