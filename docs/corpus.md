# Corpus replays and design lessons

Model phase changes as separate rows, update independent facts inside a row with `stay`, and give every active resource its own lifetime.

The corpus covers 200 cases, 725 named runs, 977 observation rows, and 3,146 executable event deliveries modeled from supplied pseudocode and schedules (including historical bugs). Passing confirms each model matches the asserted observations; tests do not execute the original source applications.

## Reproduce a case

Run the full corpus check and generate the offline inspector (`artifacts/corpus.html`) with the sibling repository at `../implicit-state-machines-examples` (or set `FSM_CORPUS`):

```sh
pnpm run corpus
```

`pnpm run corpus` opens every run in the inspector and clicks every event. `pnpm run consumer` compiles all corpus models against packed declarations and checks every observation across TypeScript 5.9, 6.0, and 7.0.

Run focused checks without the sibling corpus directory:

```sh
pnpm exec vitest run tests/corpus.test.ts -t 'original/graphs/pipeline'
pnpm exec vitest run tests/corpus.test.ts -t 'autosave/new-document / Overlap'
pnpm exec vitest run tests/scoreboards.test.ts tests/documents.test.ts tests/interleave.test.ts
```

- [`corpus/source.json`](../corpus/source.json) pins each source digest and run row count so edited, added, or missing source files fail the check.
- [`corpus/suite.ts`](../corpus/suite.ts) checkpoints compare only listed top-level fields (strict equality inside each field, so empty maps or arrays must be empty) and `$outputs` since the preceding checkpoint.
- Timeouts, server commits, and reply deliveries are separate events when ordering matters. Prose-to-event mappings are hand-written, so passing checks cannot prove every prose interpretation.

## Lessons from head-to-head comparisons

### Delivery quotes need a protocol

[`examples/quote.ts`](../examples/quote.ts) implements the same carrier-vs-deadline race as a single-row model and as a multi-row table. Both produce identical receipts (including a zero quote) in [`tests/interleave.test.ts`](../tests/interleave.test.ts), but only the multi-row table removes `checkout` from `next` and returns `false` from `can` until a price wins. Single-row models hide unreachable phases in data fields and silently accept early clicks (`stay` still commits unchanged fields; use `refuse(reason)` to reject commands).

[`tests/quote.test.ts`](../tests/quote.test.ts) exercises a zero quote, a late reply after checkout, and a failed request at 1,999 ms: using `stay` on failure keeps the 2,000 ms deadline armed so the fallback wins without issuing a second carrier call.

### Changing dashboards need per-subscription ownership

In [`corpus/supervision.ts`](../corpus/supervision.ts), closing an old B subscription drops a replacement B, and visibility checks alone accept a stale score after B rejoins. [`examples/scoreboards.ts`](../examples/scoreboards.ts) fixes both defects with keyed `f.watch<number>()("games", ...)`.

[`tests/scoreboards.test.ts`](../tests/scoreboards.test.ts) compares the keyed watch against a hand-written registry: both keep A, close old B, accept new B, and drop stale scores (including when a reply is already queued across removal and re-addition). Each uninterrupted key membership gets a fresh revocable scope; include a generation in the key when replacement happens within one commit.

### Document saves need two clocks

[`corpus/autosave.ts`](../corpus/autosave.ts) reproduces overlapping creates, FIFO writes, and locks that reject a second visual change. While [`examples/auto-save.ts`](../examples/auto-save.ts) collapses queued edits to the latest draft, [`examples/documents.ts`](../examples/documents.ts) keeps every expired draft during normal editing by separating the pending-edit debounce from the queue-head write lifetime (capturing visibility at edit time and reading the record ID at dispatch).

The live model serializes creation, pairs responses with their drafts, and blocks blind retries after ambiguous failures until `reconcile` supplies the authoritative result ([`tests/documents.test.ts`](../tests/documents.test.ts)). Keep the actor started for the session; stopping cannot undo a remote commit, so durable workflows still require idempotent writes and reconciliation.

### Callback order needs a witness

[`examples/release.ts`](../examples/release.ts) exposes a discovery result to two listeners (job scheduling and dependency expansion), where a premature scan can launch packaging before tests run.

`interleave` enumerates valid merges of ordered event feeds (with optional fixed `before`/`after` steps) and returns replayable witness traces when delivery order changes the outcome ([`tests/interleave.test.ts`](../tests/interleave.test.ts) exercises 30 merges of three feeds, identical-state effect differences, faults, and budget limits). Unlike `verify`, `interleave` tests whether concrete concurrent callbacks commute: `same` covers only the supplied finite feeds, budgets return `limited`, and divergence can be intentional (as in first-response-wins quotes).

## Runtime cost and scope boundaries

- [`corpus/suite.ts`](../corpus/suite.ts) maps 198 imperative fixtures onto `stay` transitions (cloning inputs and outputs to isolate source mutations) and replays [`examples/quote.ts`](../examples/quote.ts) and [`examples/release.ts`](../examples/release.ts) directly. The harness stays outside the published package.
- The library leaves structural sharing to transition mappers. Keyed work scans its active key set on each commit. `interleave` grows combinatorially, so include only the independent callbacks under investigation.
- Core runtime covers nested states with history (`f.nest`, `f.history`) and in-memory compensating cleanup (`f.resource`), but intentionally omits durable job stores, distributed locks, crash-safe compensation across restarts, and parallel statechart regions. Those concerns remain in application code.
