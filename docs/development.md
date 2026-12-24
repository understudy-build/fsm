# Development and checks

Use Node 24 and pnpm 12 from the repository root. The packed tarball ships `dist/`, `README.md`, `docs/`, and `LICENSE.md`; links to `examples/` and `tests/` refer to the repository checkout.

## Commands

| Command               | What it does                                                                                                                                                                                                                                                                                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm run check`      | Everything below except `corpus` and `compare`, after format, lint, typecheck and tests. Run it before a commit.                                                                                                                                                                                                                                                        |
| `pnpm run consumer`   | Packs the library, then typechecks every TS and TSX snippet in `README.md` and `docs/`, runs every TS snippet and compares its output, runs the packed `fsm-visual`, checks that a module importing only `@understudy-build/fsm` can emit its declarations, and enforces the [type instantiation budget](design.md#type-checking-cost), on TypeScript 5.9, 6.0 and 7.1. |
| `pnpm run size`       | Measures [bundle sizes](design.md#bundle-costs) against their budgets and checks tree-shaking in esbuild and Vite.                                                                                                                                                                                                                                                      |
| `pnpm run benchmark`  | Bundles and runs five consumers: toggle, actor, request, payment and auto-save. The first three have size budgets.                                                                                                                                                                                                                                                      |
| `pnpm run demo`       | Writes `artifacts/autosave.html`, an offline page for debounce, retries, delays and cancellation.                                                                                                                                                                                                                                                                       |
| `pnpm exec changeset` | Records a changeset. Add one to any pull request that changes what the package publishes.                                                                                                                                                                                                                                                                               |
| `pnpm run corpus`     | Checks source digests and replays [725 corpus runs](corpus.md#reproduce-a-case) into `artifacts/corpus.html`. Needs the sibling corpus.                                                                                                                                                                                                                                 |
| `pnpm run compare`    | [Compares behavior](#behavioral-comparisons) with sibling checkouts. Set `FSM_PROJECTS` if they are not in the parent directory.                                                                                                                                                                                                                                        |

The [inference tests](../tests/inference-contracts.ts) check the same calls against the machine definitions and the declarations they emit. When changing inference, cover the exact type a caller gets and a call TypeScript must reject. Keep inferred types in comments near the relevant expression in the guides.

The snippet check compares what each `console.log` prints with the comment beside it, the comment lines below it, or the `text` block after the snippet. It ignores durations, paths and quote style. A comment can explain a value after a comma or in parentheses, as in `// true, a draft accepts submit`.

### Compare dispatch throughput

Build both revisions with the same compiler, then run `node scripts/dispatch.mjs /path/to/reference/dist` from the current checkout on an idle machine, and not alongside `pnpm run check`. The reference must have the current API, because both builds run the same consumer. The script reports the median of 15 samples after four warmups and fails if throughput falls by more than 5%.

### Work on the inspector

`src/visual/` is the panel, which runs in the page. `src/visual/source/` is `fsm-visual`, which runs in Node and is the only code that reads or writes TypeScript. The panel and `explain` both read `src/facts.ts`. A simulation in the panel is `reproduce` on the recording of the actor, cut at the step on screen.

`pnpm test` runs the tests of both twice: from `src`, then from `dist`, where the build has bundled the panel and shortened private names. To run them on the last build alone, use `pnpm exec vitest run --mode dist tests/visual.test.ts tests/visual-source.test.ts`.

## Install in another app

Build the package in the repository root (`pnpm install --frozen-lockfile && pnpm run build`), then create the archive.

```sh
pnpm pack --pack-destination artifacts
```

From an app next to the `fsm` checkout, install the archive.

```sh
pnpm add ../fsm/artifacts/understudy-build-fsm-0.1.0.tgz
```

Your app needs `strict` TypeScript, an ES2022 target, and DOM or Node types for `AbortSignal`. `exactOptionalPropertyTypes` can be on or off. Install your framework and validator yourself.

## Run guide examples in a sibling app

Some guides import a local file such as `./quote.js`. Copy [`examples/quote.ts`](../examples/quote.ts) beside the snippet, with any local module it imports, and keep the `.js` suffix in the import. Then replace the repository paths in the copies:

| Repository import        | Package import                     |
| ------------------------ | ---------------------------------- |
| `../src/index.js`        | `@understudy-build/fsm`            |
| `../src/activities.js`   | `@understudy-build/fsm/activities` |
| `../src/workflow.js`     | `@understudy-build/fsm/workflow`   |
| `../src/compose.js`      | `@understudy-build/fsm/compose`    |
| `../src/react.js`        | `@understudy-build/fsm/react`      |
| `../src/persist.js`      | `@understudy-build/fsm/persist`    |
| `../src/verify.js`       | `@understudy-build/fsm/verify`     |
| `../src/inspect.js`      | `@understudy-build/fsm/inspect`    |
| `../src/visual/index.js` | `@understudy-build/fsm/visual`     |

## Examples in the checkout

| Example                                                                                                                                                                 | Demonstrates                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [`examples/city.ts`](../examples/city.ts)                                                                                                                               | A single `f.run` infers the event payload, loading data and result                                     |
| [`examples/auto-save.ts`](../examples/auto-save.ts)                                                                                                                     | Valibot schema rows, debounced save, `f.stay` queued edits, `onUnsubscribe: "finish"`                  |
| [`examples/payment.ts`](../examples/payment.ts)                                                                                                                         | Finite result `match`, shared public/task names, `match` over emitted outputs, `f.after` timeout       |
| [`examples/account.ts`](../examples/account.ts)                                                                                                                         | Concurrent tasks, partial results and an inferred union of failure reasons                             |
| [`examples/player.ts`](../examples/player.ts)                                                                                                                           | `nest` hierarchy and group-narrowed live views                                                         |
| [`examples/editor.ts`](../examples/editor.ts)                                                                                                                           | Flat `group` sharing a `child` across `writing` and `preview`                                          |
| [`examples/overlay.ts`](../examples/overlay.ts)                                                                                                                         | `parallel` regions that share `play`, `pause` and `seek`                                               |
| [`examples/checkout.ts`](../examples/checkout.ts)                                                                                                                       | Returning a child result to the parent with `done`                                                     |
| [`examples/socket.ts`](../examples/socket.ts)                                                                                                                           | `join` concurrent child completion + [`socket-store.ts`](../examples/socket-store.ts) tree persistence |
| [`examples/search.ts`](../examples/search.ts)                                                                                                                           | `f.returns` for progress handlers, inferred results, typed refusals and outputs                        |
| [`examples/picker.ts`](../examples/picker.ts)                                                                                                                           | A generic search function determines the items in the results and the payload of `pick`                |
| [`examples/scoreboards.ts`](../examples/scoreboards.ts)                                                                                                                 | Per-key subscriptions with keyed `watch`                                                               |
| [`examples/documents.ts`](../examples/documents.ts)                                                                                                                     | Conditional `when` on separate debounce and FIFO write lifetimes with explicit reconciliation          |
| [`examples/quote.ts`](../examples/quote.ts)                                                                                                                             | Multi-row protocol vs single-row reducer on a carrier-vs-deadline race                                 |
| [`examples/release.ts`](../examples/release.ts)                                                                                                                         | Listener ordering race witnessed by `interleave`                                                       |
| [`examples/auto-save-react.tsx`](../examples/auto-save-react.tsx), [`editor-react.tsx`](../examples/editor-react.tsx), [`video-react.tsx`](../examples/video-react.tsx) | React `useMachine` / `useActor` ownership, child views, and media callbacks                            |

## Behavioral comparisons

`pnpm run compare` runs the same scenario against `mini-fsm`, `blog`, `turn-v1`, `turn-v2` and `waystate`:

1. Unmount during auto-save (begin A, queue B, drop last subscriber of a `run: "observed"` actor, resolve A, resubscribe): Turn v1 aborts A and sends A, A, B; `mini-fsm` and `@understudy-build/fsm` send A, B without revision counters.
2. Cancel and repeat with identical input, delivering the old reply first: Waystate, Turn v2, and `@understudy-build/fsm` keep only the fresh reply; in `@understudy-build/fsm` the old cancel send also turns stale and reply events stay private.

## Production bundles

Set `process.env.NODE_ENV` to `"production"` when bundling. A browser import without a `process` global also runs in production mode. Production skips the checks for declaration mistakes that TypeScript already reports, such as a malformed table, a duplicate activity or an extra service. It keeps schema parsing, service lookup and the feedback limit. Four errors carry a code instead of a message:

| Production error | Meaning                            |
| ---------------- | ---------------------------------- |
| FSM2             | The target state does not exist.   |
| FSM3             | No branch matched the event.       |
| FSM4             | The source state does not exist.   |
| FSM5             | The state cannot handle the event. |

The build shortens the private property names listed in [`scripts/compact.mjs`](../scripts/compact.mjs). Never add a public property to that list. The bundle checks run esbuild and Vite output with user-defined names that collide with the shortened ones.
