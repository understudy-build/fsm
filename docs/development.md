# Development and checks

Use Node 24 and pnpm 12 from the repository root. The packed tarball ships `dist/`, `README.md`, and `docs/`; links to `examples/` and `tests/` refer to the repository checkout.

## Commands

| Command              | What it checks                                                                                                                                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm run consumer`  | Packs the library, typechecks every TS/TSX snippet across `README.md` and `docs/*.md`, executes every TS snippet, and enforces the [type instantiation budget](design.md#type-checking-cost) on TS 5.9, 6.0, 7.0. |
| `pnpm run check`     | Runs format, lint, typecheck, unit tests, build, consumer check, bundle checks, benchmarks, authoring count, and offline demo.                                                                                    |
| `pnpm run size`      | Measures [bundle sizes](design.md#bundle-costs) and verifies tree-shaking boundaries across esbuild and Vite (Rolldown).                                                                                          |
| `pnpm run benchmark` | Builds and executes toggle, actor, request, payment, and auto-save consumers (`--baseline` adds [historical commits](design.md#historical-measurements)).                                                         |
| `pnpm run demo`      | Generates `artifacts/autosave.html` for offline testing of debounce, retries, delays, and cancellation.                                                                                                           |
| `pnpm run corpus`    | Verifies source digests and replays [725 corpus runs](corpus.md#reproduce-a-case) into `artifacts/corpus.html` (needs sibling corpus).                                                                            |
| `pnpm run compare`   | Compares behavior against sibling checkouts (`mini-fsm`, `blog`, `turn-v1`, `turn-v2`, `waystate`; override parent via `FSM_PROJECTS`).                                                                           |

To compare dispatch throughput, build both revisions with the same compiler, then run `node scripts/dispatch.mjs /path/to/reference/dist` from the current checkout on an idle host. The script alternates the two minified builds for each workload. It discards four warmups, reports the median of 15 samples, and exits with an error if throughput falls by more than 5%. Run it separately from `pnpm run check` to avoid timing test workers.

## Install in another app

Build the package as described [in the README](../README.md#install), then create the archive in the repository root.

```sh
pnpm pack --pack-destination artifacts
```

From an app next to the `fsm-prototype` checkout, install the archive.

```sh
pnpm add ../fsm-prototype/artifacts/local-fsm-0.1.0.tgz
```

Use strict TypeScript with ES2022 and DOM or Node types for `AbortSignal`. Install the framework or validator used by your app separately.

## Run guide examples in a sibling app

The [README examples](../README.md#run-a-search) import the installed package directly. Some guides also import local files. For an import such as `./quote.js`, copy [`examples/quote.ts`](../examples/quote.ts) beside the snippet and keep the `.js` suffix for the compiled output. Copy any other local modules it imports. Replace repository paths in the copied files using the table below.

| Repository import   | Package import       |
| ------------------- | -------------------- |
| `../src/index.js`   | `@local/fsm`         |
| `../src/output.js`  | `@local/fsm/output`  |
| `../src/wait.js`    | `@local/fsm/wait`    |
| `../src/batch.js`   | `@local/fsm/batch`   |
| `../src/react.js`   | `@local/fsm/react`   |
| `../src/persist.js` | `@local/fsm/persist` |
| `../src/verify.js`  | `@local/fsm/verify`  |

## Examples in the checkout

| Example                                                                                                                                                                 | Demonstrates                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [`examples/auto-save.ts`](../examples/auto-save.ts)                                                                                                                     | Valibot schema rows, debounced save, `f.stay` queued edits, `onUnsubscribe: "finish"`                    |
| [`examples/payment.ts`](../examples/payment.ts)                                                                                                                         | Finite result `match`, shared public/task names, `f.after` deadline                                      |
| [`examples/account.ts`](../examples/account.ts)                                                                                                                         | Independent concurrent tasks with selective restart keys and shared deadline                             |
| [`examples/player.ts`](../examples/player.ts)                                                                                                                           | `f.nest` hierarchy, `f.history`, and group-narrowed live views                                           |
| [`examples/editor.ts`](../examples/editor.ts)                                                                                                                           | Flat `f.group` sharing a `f.child` across `writing` and `preview`                                        |
| [`examples/checkout.ts`](../examples/checkout.ts)                                                                                                                       | Returning a child result to the parent with `done`                                                       |
| [`examples/socket.ts`](../examples/socket.ts)                                                                                                                           | `f.join` concurrent child completion + [`socket-store.ts`](../examples/socket-store.ts) tree persistence |
| [`examples/search.ts`](../examples/search.ts)                                                                                                                           | Explicit `f.machine<Contract>()` with `f.task` progress (`each`) and `f.after` deadline                  |
| [`examples/scoreboards.ts`](../examples/scoreboards.ts)                                                                                                                 | Per-key subscriptions with keyed `f.watch`                                                               |
| [`examples/documents.ts`](../examples/documents.ts)                                                                                                                     | Conditional `when` on separate debounce and FIFO write lifetimes with explicit reconciliation            |
| [`examples/quote.ts`](../examples/quote.ts)                                                                                                                             | Multi-row protocol vs single-row reducer on a carrier-vs-deadline race                                   |
| [`examples/release.ts`](../examples/release.ts)                                                                                                                         | Listener ordering race witnessed by `interleave`                                                         |
| [`examples/auto-save-react.tsx`](../examples/auto-save-react.tsx), [`editor-react.tsx`](../examples/editor-react.tsx), [`video-react.tsx`](../examples/video-react.tsx) | React `useMachine` / `useActor` ownership, child views, and media callbacks                              |

## Behavioral comparisons

`pnpm run compare` exercises three behavioral baselines against sibling checkouts:

1. Unmount during auto-save (begin A, queue B, drop last subscriber, resolve A, resubscribe): Turn v1 aborts A and sends A, A, B; `mini-fsm` and `@local/fsm` send A, B without revision counters.
2. Cancel and repeat with identical input, delivering the old reply first: Waystate, Turn v2, and `@local/fsm` keep only the fresh reply; `@local/fsm` also revokes the old cancel action and keeps reply events private.
3. Packed verification of auto-save across two drafts (one empty) visits 11 data states across 4 tags, makes 66 attempts, and replays all 9 edges.

## Production bundles

The build shortens private compiler and scheduler property names across the emitted ES modules. Keep public properties out of the list in [the build script](../scripts/compact.mjs). Compiled plans expose metadata such as task names and reply tags. Private symbols keep service binding and scheduler startup out of the public interface. The bundle checks execute both esbuild and Vite output with user-defined names that overlap those private names.

Set `process.env.NODE_ENV` to `"production"` when bundling. Direct browser imports without a `process` global also use production mode. Development checks declaration mistakes such as malformed event tables, conflicting internal events, duplicate activities and extra service bindings. TypeScript checks these declarations during authoring. Production skips those development diagnostics and retains runtime payload checks, schema parsing, service lookup and the feedback limit.

| Production error | Meaning                                              |
| ---------------- | ---------------------------------------------------- |
| FSM1             | A transition returned invalid fields.                |
| FSM2             | The target state does not exist.                     |
| FSM3             | No branch matched the event.                         |
| FSM4             | The source state does not exist.                     |
| FSM5             | The state cannot handle the event.                   |
| FSM6             | The payload needs plain fields with enumerable keys. |
| FSM7             | The task name conflicts with a Promise method.       |
