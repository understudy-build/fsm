# What the replays changed

Use a separate row when a phase changes which actions are legal. Update independent facts within one row using `stay`. Give each active resource a lifetime of its own.

The exercise covers 200 cases, 725 named runs and 977 observation rows. The executable schedules contain 3,146 event deliveries. These are models of the supplied pseudocode and schedules. The runs include failures and historical bugs. A passing test means the model reproduced the asserted observations. The tests do not run the source applications.

## Reproduce a case

Run `pnpm corpus` with the original directory at `../implicit-state-machines-examples`, or set `FSM_CORPUS` to its location. Open `artifacts/corpus.html` offline. Search by title or path, choose a run and step through the inputs. The inspector shows the reported observation at the end of its row, the fields changed by each event, emitted outputs, a full snapshot and the TypeScript definition. It bundles the schedules, source excerpts and executable models locally.

The inspector check opens every run and clicks every event. The packed consumer compiles all models against the installed declarations and checks every observation with TypeScript 5.9, 6.0 and 7.0.

Run a focused check without the sibling directory.

```sh
pnpm exec vitest run tests/corpus.test.ts -t 'original/graphs/pipeline'
pnpm exec vitest run tests/corpus.test.ts -t 'autosave/new-document / Overlap'
pnpm exec vitest run tests/scoreboards.test.ts tests/documents.test.ts tests/interleave.test.ts
```

[The index](corpus/source.json) pins each source digest and each run's row count. The source check fails on edited, added or missing case files. [The test](tests/corpus.test.ts) checks the model inventory and every named schedule. A [checkpoint](corpus/suite.ts) compares only the listed top-level fields, with strict equality inside each field. An empty map or array must really be empty. `$outputs` compares the ordered outputs since the preceding checkpoint. Intermediate checkpoints let a single row assert what happened before and after a completion.

Inputs such as a timeout, a server commit and delivery of its reply are separate events when their order matters. Explicit time values and callback events stand in for the environment. The live actor tests use a virtual clock and separately controlled promises. The observation text is never an input to a reducer. The mapping from prose to events and assertions is hand-written, so the checks cannot prove the interpretation of every sentence.

## What won on the same task

### Delivery quotes need a protocol

[Both definitions](examples/quote.ts) let the carrier and deadline race. The one-row model receives explicit callbacks. The multi-row table owns the request and its two-second deadline. [The test](tests/interleave.test.ts) compares the resulting receipts, including a zero quote. Both agree on the price. With separate rows, `checkout.next` has no checkout method until a price wins, and `can` is false while waiting. The one-row version accepts an early click and changes nothing. A `stay` still commits when its fields are unchanged. Use `refuse(reason)` for a rejected command.

The [live checkout tests](tests/quote.test.ts) exercise a zero quote, a late reply after checkout and a failed request at 1,999 ms. A failure uses `stay` to keep the deadline. The fallback still wins at 2,000 ms and the carrier sees one request. The source leaves request failure unspecified. Waiting for the existing deadline is a design choice.

The extra state declarations pay for themselves here. Prefer the table for payment, resource handoff and any protocol where actions depend on a phase. A single row cannot show an unreachable phase hidden in a data field.

### A changing dashboard needs ownership per subscription

[The original scenario](corpus/supervision.ts) loses the new B subscription when an old B closes. Checking visibility also accepts an old score after B rejoins. The [live dashboard](examples/scoreboards.ts) intentionally fixes both defects.

[The comparison](tests/scoreboards.test.ts) runs the same workload against a hand-written registry with identity checks and `each`. Both retain A, close the first B, accept the new B and discard the old score. The registry needs a map, a refresh callback, a listener per game and explicit cleanup. With `each`, the caller supplies the visible keys and a subscription function. The actor owns the diff and checks identity again at delivery. An additional test removes and restores a key while an old reply is already in the mailbox.

This borrows the distinction between an address and an allocation from resource handles. An ID is the address. The actor gives each uninterrupted membership a fresh revocable scope. A repeated ID without a committed absence keeps that scope. Include a generation in the key when replacement happens in one commit.

### Document saves need two clocks

The [historical models](corpus/autosave.ts) reproduce overlapping creates, FIFO writes, and a lock that rejects a second visual change. The existing [small autosave](examples/auto-save.ts) keeps only the latest queued text. Applying that policy everywhere would drop B in a queue of A, B and C.

[The live document queue](examples/documents.ts) keeps every expired draft during normal editing. A debounce belongs to the pending edit. A write belongs to the queue head. Visibility is captured at edit time and the record ID is read at dispatch. A flush keeps the active write, replaces unstarted work with the latest document and waits for edits made during the flush. The example uses one actor per editable document and a typed write service. It models one text field and visibility, with no network or persistence adapter.

The live version intentionally serializes creation, pairs each response with its own draft and blocks blind retries after an ambiguous failure. Supply the authoritative result through `reconcile` before retrying. [Tests](tests/documents.test.ts) cover equal text, visibility-only changes, interrupted requests and lost acknowledgements. Keep the actor started for the document session. Stopping or losing the process cannot undo a remote commit. Use idempotent writes and durable reconciliation where a restart can repeat a request.

### Callback order needs a witness

The [pipeline](examples/release.ts) exposes a discovery result to two listeners. One schedules jobs and the other expands the dependency graph. A premature scan can launch packaging before any test has run.

`interleave` takes the order within each source as a constraint and enumerates valid merges. A fixed suffix lets the caller observe a later consequence. With the premature scan, compile first starts packaging, discovery first waits. Expanding dependencies before the scan makes both schedules wait. A returned trace can be fed straight to `replay`. The [tests](tests/interleave.test.ts) also exercise 30 valid merges of three feeds, effects with identical final state, faults and bounded exploration.

This answers a different question from `verify`. Given concrete callbacks, can a change in delivery order alter the outcome? The default observation compares final state, ordered outputs and ordered refusal reasons. Supply `observe` to compare a specific result. A `same` result covers only the supplied finite feeds. Budgets return `limited`. A divergence can also be the contract, as with first-response-wins quotes.

## Where the cost goes

The [test harness](corpus/suite.ts) maps each step in the 198 imperative fixtures to a `stay` transition in a `machine` table. It clones the data, payload and returned outputs to isolate the source examples’ mutations. The other two cases replay the [quote](examples/quote.ts) and [pipeline](examples/release.ts) tables directly. The harness stays outside the package.

The library leaves copying to each transition. Immutable updates can share unchanged data. Keyed work scans its key set on each active commit. Interleaving grows combinatorially, so model only the independent callbacks under investigation.

The corpus demonstrates application-level models for history, supervision, compensation and recovery. The runtime has no durable job store, distributed lock manager, automatic compensation or general hierarchical statechart scheduler. Those decisions stay visible in the examples.
