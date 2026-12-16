# Design and bundle costs

`@local/fsm` splits state transitions from execution ownership: the machine decides whether an event can change state, and the actor decides whether the caller or worker still owns the active visit. A second search for the same city produces the same tag and fields as the first, yet the first response must never overwrite the second.

| Question                            | Governing mechanism                                                                           |
| ----------------------------------- | --------------------------------------------------------------------------------------------- |
| Which fields and actions are legal? | Active state tag and schema. A [quote](../examples/quote.ts) cannot check out before pricing. |
| Is a captured action still valid?   | Visit identity. Re-entering the same tag starts a new visit and invalidates prior handles.    |
| Should async work restart?          | Owner scope and restart key. Changing teams replaces permissions while keeping profile alive. |
| Does work survive unmount?          | Active subscribers, `start()`, and the task's `onUnsubscribe` policy.                         |

## Transition model

### Unified table syntax

`machine(initial, rows)` compiles one row format across flat, nested, and explicit-contract machines (`machine<Contract>()({ initial, states, internal })`). String values name destinations, `to` maps fields, and `stay` preserves the current visit. Row entries holding a private declaration symbol compile as activities (`task`, `after`, `deadline`, `debounce`, `batch`, `resource`, `when`, `child`, `join`), so ordinary events never collide with property names such as `expand`, `task`, `after`, or `done`.

Each activity reserves deterministic private outcome tags (`<name>.done`, `<name>.fail`, `<name>.after`, or `<child>.done.<state>`) so pure replay and simulation share one graph. Live actors reject public sends of reserved or `internal` tags. Renaming an activity changes its recorded replay tags.

### Field propagation and schema boundaries

`state<Fields>()` attaches a runtime marker so bare transitions copy own enumerable fields and write `_tag` last (`Fields` is erased by TypeScript). Plain rows discard event fields. Use a projector (`state((input) => ...)`) for trusted field selection and `schema(validator)` for untrusted input via synchronous [Standard Schema v1](https://standardschema.dev/schema) (shared with [persist.ts](../src/persist.ts)).

- Bare public transitions strip `_tag` before schema validation; mappers pass schema input directly. Tasks and timers feed the latest source state into bare destination projectors or schemas; children feed final fields; joins feed `{ [member]: finalState }`.
- Validation runs once per accepted transition before commit or output delivery. Initial states and restored snapshots must already hold parsed output.
- Top-level non-enumerable fields are rejected because object spread drops them. On `stay`, if a validator clones plain data identically (same prototype, own keys, descriptors, and values), the runtime reuses the prior reference so keyed tasks do not spuriously restart.
- Schema failures throw `ValidationError` on direct sends and route to `onError` on queued or private deliveries. Refusals carry typed business reasons and bypass destination parsing.
- Transitions must finish synchronously; returning a Promise from a validator throws `TypeError` (run async validators via `persist.decode` before dispatch).

### Automatic transitions and activity lifetimes

`when` rules evaluate in declaration order and chain until a state settles; only the final settled state starts work. The accepted step carries a non-enumerable path so `verify` records intermediate edges and the scheduler detects group exits followed by immediate re-entry. Returning to a dataless state throws `RangeError` before commit (excluding `_history` metadata on history-enabled charts); stateful chains cap at 1,000 automatic transitions (`RangeError`).

- Relative timers (`after`), absolute timestamps (`deadline`), and quiet periods (`debounce`) share one timer scheduler. Accepted public events reset `debounce` even on equal-field `stay` updates; private replies do not.
- `batch` evaluates its ID selector once per commit, compares ordered IDs for restarts, runs one service per distinct ID under a shared `AbortController`, and aborts siblings on the first rejection without relying on `AbortSignal.any` ([`tests/batch.test.ts`](../tests/batch.test.ts)).
- `resource` releases its acquired receipt whenever the owning visit ends, its key changes, or the actor pauses or stops. Late acquisitions go straight to release on an independent `AbortSignal`. Release failures report `ReleaseFailed` with a single-use `retry()` callback that must stay outside persisted snapshots.
- On `task`, selecting `input: "field"` also makes that field the default restart key (`Object.is` comparison, missing fields read as `undefined`). Pass an explicit `key` to override, or omit both to keep the task bound to the visit.

| Input while active                   | Visit effect         | Work effect                                                                         |
| ------------------------------------ | -------------------- | ----------------------------------------------------------------------------------- |
| Progress update                      | `stay`               | Keeps active request and original timeout.                                          |
| New query or retry                   | `to("loading", ...)` | Aborts old request and starts a new visit, even with identical fields.              |
| Switch key in a session              | `stay` with new key  | Replaces only the keyed activity; keeps unkeyed siblings alive.                     |
| Edit during auto-save                | `stay`               | Finishes current write and retains only the latest queued text.                     |
| Write finishes with queued text      | `to("saving", ...)`  | Starts a new visit even for identical text; paused actors wait for a reader.        |
| Last reader leaves without `start()` | Preserves visit      | Cancels ordinary work; tasks with `onUnsubscribe: "finish"` complete current reply. |
| Explicit `stop()`                    | Revokes all handles  | Aborts everything including finishing tasks; retains last state for restart.        |

### Commit and delivery order

Nested sends return `{ _tag: "queued" }` so earlier observers and outputs finish first. At delivery, bound actions re-check visit identity and worker replies re-check activation identity.

```mermaid
flowchart LR
  Input["Send / Reply"] --> Decide["Mapper + schema + work keys"]
  Decide -.->|invalid or throws| AbortCommit["Keep current visit (throw or onError)"]
  Decide -.->|refused or ignored| StepHook["onStep only"]
  Decide -->|accepted| Publish["Detach old scopes, publish state, abort old work"]
  Publish --> Notify["waitFor -> onStep -> subscribers -> onOutput -> child done"]
  Notify --> Drain["Drain queued messages"]
  Drain --> StartWork["Start work for surviving state"]
```

Direct mapper and schema errors throw to the caller before commit; queued, worker, and observer errors route to `onError`. If `onError` itself throws, the actor finishes notifying remaining observers and starting entry work, then rethrows the reporter error in a microtask.

### Views, groups, and child trees

- Live views bundle `state`, bound `actions`, and declared `children` into one snapshot that updates when state changes, a visit renews, or any child commits. `view.can` checks own action presence without running mappers.
- React starts `useMachine` on its first committed subscription, survives Strict Mode subscription replay without duplicating requests, keeps SSR and discarded renders cold, and uses `useInsertionEffect` so real unmounts stop synchronously while transient `<Activity>` hides release on a microtask if no subscriber returns.
- `nest(initial, rows)(common)` resolves targets outward into qualified dotted leaf paths so pure replay, verification, and simulation share one flat edge representation. Flat `group(rows, common)` shares one child lifetime across member rows without importing the nested compiler.
- Declared `child` entries compile to the same activation and cancellation engine as manual `slot` workers, adding private `<child>.done.<state>` transitions. `join` counts unfinished members before starting any and submits one private `<join>.done` reply keyed by member name once all finish.
- `persist.tree` snapshots active children and completed join members synchronously before async schema validation. Restoring seeds the first visit and partial join results, restarts active tasks and relative delays, preserves absolute deadline timestamps, and skips re-running completed members.

## Verification and simulation limits

- `analyze` checks structural reachability on declared edges without running mappers or guards.
- `verify` explores sampled transitions breadth first, deduplicating states (ignoring `Map`/`Set` insertion order) and checking `transitions` before deduplication. Passing a goal check proves an escape path exists in the sample, not that users or schedulers will take it.
- Pure `verify` and `replay` can deliver both `fail` and `done` to the same visit. `simulate` runs the actor session with pending job handles and one virtual clock across the whole child tree, enforcing single-settlement and activation-ID checks.
- `explore` searches sampled events, task outcomes, and clock advances breadth first without merging equal states (identical data can hide a spent task or different remaining deadline). Manual workers, slots, and real I/O require live actor or integration tests.

## Bundle costs

### What each import includes

`pnpm run size` bundles compiled ESM for ES2022 browsers (`esbuild` 0.28.2, production minification, gzip level 9, framework peers external) and verifies tree-shaking boundaries in both esbuild and Vite (Rolldown).

| Consumer                         | Included modules and boundaries                                                                                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `machine` (no activities)        | Compiled rows and bound `next` actions; omits scheduler, validation, groups, children, and actors.                                                                  |
| `machine` + `actor` (sync)       | Adds queue, subscriptions, and visit checks; omits the async scheduler.                                                                                             |
| `machine` with `task` or `after` | Pulls in only the imported activity compiler and shared scheduler.                                                                                                  |
| Trusted `state<Fields>()`        | Separate from `schema`; keeps Standard Schema adapter and `ValidationError` out of trusted bundles.                                                                 |
| Optional activities              | `when`, `deadline`/`debounce`, `resource`, `batch`, `emit`, `waitFor`, `on`, `across`, `keyed`, `group`, `nest`/`history`, and `child` each enter only if imported. |
| Framework `useActor`             | Observes an existing actor without pulling in actor creation or work scheduling.                                                                                    |
| React `useMachine`               | Adds committed-render callback forwarding (`follow.js`); Vue, Svelte, and Solid omit it.                                                                            |

### Entry points and example workloads (`0bbdc27`)

All sizes are browser ES2022 ESM in bytes (`esbuild` 0.28.2, minified, gzip level 9, default Brotli, framework peers external).

| Import or workload                      | Minified |     Gzip |   Brotli |
| --------------------------------------- | -------: | -------: | -------: |
| `machine`                               |  2,870 B |  1,471 B |  1,299 B |
| `machine`, `actor`                      |  5,418 B |  2,640 B |  2,365 B |
| `machine`, `actor`, `task`              |  9,254 B |  4,285 B |  3,869 B |
| `machine`, `actor`, `task`, `after`     | 10,397 B |  4,728 B |  4,278 B |
| `benchmarks/request.ts`                 |  9,597 B |  4,430 B |  4,006 B |
| React `useActor`                        |  1,057 B |    577 B |    511 B |
| Solid `useActor`                        |  1,065 B |    577 B |    511 B |
| Svelte `useActor`                       |  1,185 B |    620 B |    556 B |
| Vue `useActor`                          |  1,167 B |    634 B |    564 B |
| Solid `machine` + `useMachine`          |  6,214 B |  2,960 B |  2,664 B |
| Svelte `machine` + `useMachine`         |  6,250 B |  2,963 B |  2,674 B |
| Vue `machine` + `useMachine`            |  6,319 B |  3,008 B |  2,715 B |
| React `machine` + `useMachine`          |  7,345 B |  3,416 B |  3,092 B |
| `examples/auto-save.ts` (incl. Valibot) | 15,374 B |  6,508 B |  5,932 B |
| `examples/payment.ts` (incl. Valibot)   | 15,677 B |  6,626 B |  6,043 B |
| React autosave editor (incl. Valibot)   | 18,282 B |  7,687 B |  6,973 B |
| React editor with child (incl. Valibot) | 24,109 B |  9,892 B |  8,985 B |
| All `@local/fsm` core exports           | 28,198 B | 11,269 B | 10,247 B |
| All `@local/fsm/verify` exports         | 14,964 B |  6,268 B |  5,726 B |
| All `@local/fsm/persist` exports        |  4,380 B |  1,907 B |  1,718 B |

`flat player` (`3,491 B` gzip) vs `nested player` (`4,295 B` gzip) shows `nest` + `history` adds `804` gzip bytes; flat `group` excludes `scope.js`. `machine,actor,on` measures `8,872 B` minified / `4,129 B` gzip.

### Historical measurements

Run `pnpm run benchmark --baseline` to rebuild `14b14d6`, `c746100`, `e298929`, and `ceb6286` with the current compiler. Cells show minified bytes / gzip level 9 bytes (payment and auto-save include Valibot 1.6.0).

| Consumer            | `14b14d6` (original) | `c746100` (reviewed) | `e298929` (pre-schema) | `ceb6286` (shared overload) | `9e00d86` (children) | `0bbdc27` (HEAD) |
| ------------------- | -------------------: | -------------------: | ---------------------: | --------------------------: | -------------------: | ---------------: |
| Toggle              |        3,400 / 1,512 |        3,205 / 1,474 |          2,801 / 1,402 |               2,848 / 1,432 |        2,925 / 1,472 |    2,976 / 1,524 |
| Toggle with actor   |        9,597 / 4,126 |        6,910 / 3,097 |          5,970 / 2,826 |               6,017 / 2,860 |        6,444 / 3,020 |    5,530 / 2,698 |
| Cancellable request |       11,526 / 4,850 |        8,231 / 3,626 |          7,203 / 3,330 |               7,963 / 3,627 |        7,765 / 3,556 |    9,597 / 4,430 |
| Payment (Valibot)   |       12,432 / 5,148 |        9,871 / 4,233 |          9,241 / 4,100 |              12,397 / 5,208 |       12,988 / 5,453 |   15,677 / 6,626 |
| Auto-save (Valibot) |       12,307 / 5,104 |        9,698 / 4,168 |          8,710 / 3,903 |              12,086 / 5,093 |       12,677 / 5,329 |   15,374 / 6,508 |

Sync actors dropped by 322 gzip bytes between `9e00d86` and `0bbdc27` because the scheduler tree-shakes out when no async work is imported. Async consumers pay for the scheduler, private outcome routing, input restart keys, and (for schema rows) reference preservation after validation.

- At `1414534`, browser upload fixtures (React, React DOM, icons, and video assets external) measured 1,540 gzip for pure upload (target 1,228), 2,717 for upload actor (target 2,560), 4,254 for React upload (target 4,096), and 8,808 for four combined React components (target 7,168).
- At `9e00d86`, bundling `openEditor` and `openCheckout` with row-declared children added 629 gzip bytes over manual `across`/`on` slots on `30e4ff3` (7,359 vs 6,730 gzip combined), while manual `slot` usage omitted the row compiler (6,980 gzip combined).

### Authoring cost

`node scripts/authoring.mjs --baseline` counts non-whitespace characters across the complete `payment` and `auto-save` modules (imports, services, and outputs included). On `0bbdc27`, inferred tables (`examples/`) take 2,142 combined characters (1,190 payment + 952 auto-save; 6,909 combined gzip bytes) versus 2,299 characters for explicit contract tables (`benchmarks/table-*`; 5,351 combined gzip bytes).

| Field declaration style           | Payment | Auto-save | Combined |
| --------------------------------- | ------: | --------: | -------: |
| Descriptors `14b14d6`             |   1,262 |       824 |    2,086 |
| Projectors `c746100`              |   1,249 |       930 |    2,179 |
| String helper `e298929`           |   1,153 |       849 |    2,002 |
| Shared `state` overload `ceb6286` |   1,189 |       950 |    2,139 |
| Separate `schema` export (HEAD)   |   1,190 |       952 |    2,142 |

## Design comparisons

Source, tests, adapters, and packaging started from local Turn v1 revision `98964e1` and evolved independently; no external application has been migrated. Paths below are relative to the original `understudy-build` workspace.

| Prior prototype                                                             | Kept                                                                                                                   | Trade-off accepted                                                                                                             |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `turn-v1/src/edge.ts`, `machine.ts`, `verify.ts`                            | One static target per branch; joint narrowing of source, event, result, refusal, and output; private replay events.    | Literal tables must survive inference (`Model` at generic boundaries, `ActorOf<typeof model>` at concrete sites).              |
| `turn-v2/src/model.ts`, `run.ts`                                            | Editor completion of legal next methods; visit-bound live actions.                                                     | Keep methods on a separate view rather than attaching them to serializable state snapshots.                                    |
| `waystate/src/machine.ts`, `run.ts`                                         | `at(tag)` for visit-bound actions; reusable pure input branching.                                                      | Separate `skip` from `refuse` so business refusals stop ordered fallback chains.                                               |
| `mini-fsm/src/actor.ts`, `tests/core/invoke.test.ts`                        | Finish an active mutation on unmount and pause the next; typed outputs, schema boundaries, and optional UI adapters.   | Drop redundant row-level target lists; distinguish accepted no-ops from refusals explicitly instead of via reference equality. |
| `detent/src/tasks.ts`, `actor.ts`                                           | Tasks reporting events or releasing resources; unified timeout and reply path.                                         | Do not auto-restart streams on every state change (avoids reconnect loops when stream messages update state).                  |
| `detent-v2/src/actor.ts`, `explore.ts`, `simulate.ts`                       | Independent work tracking, spent settled jobs, deterministic virtual time, and goal-reachability checks.               | Keep declared graph edges explicit instead of deriving graphs solely from samples.                                             |
| `stator/src/actor.ts`, `examples/session.ts`                                | Shared scopes owning connections across states; narrowed state reads and typed `waitFor`.                              | Explicit membership instead of parsing dots in flat state names; private replies off the public actor.                         |
| `latch/src/transitions.ts`, `graph.ts`, `actor.ts`                          | Structural graph inspection without executing mappers; shared test clock; release of late-acquired resources.          | Keep flat models free of layered parent-data and LCA-exit overhead.                                                            |
| `latch-v2/src/actor.ts`, `clock.ts`, `tests/hostile.test.ts`                | Separate `stay` from re-entry; single serialized send queue; explicit exception and cancellation tests.                | Keep nested groups and history behind explicit `nest`/`history` imports; prefer child machines for independent work.           |
| `openfacts/packages/machine/src/Machine.ts`, `apps/web/src/explore/drag.ts` | Re-check ownership at mailbox delivery; separate outputs from state; distinct contracts for streams vs one-shot tasks. | Expose ignored attempts rather than forcing every row to list every ignored event; no Effect runtime requirement.              |
