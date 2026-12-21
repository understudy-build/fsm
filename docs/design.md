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

`machine(initial, rows)` compiles one row format across flat, nested, and explicit-contract machines (`machine<Contract>()({ initial, states, internal })`). String values name destinations, `to` maps fields, and `stay` preserves the current visit. Row entries holding a private declaration symbol compile as activities (`task`, `after`, `deadline`, `debounce`, `batch`, `resource`, `watch`, `when`, `child`, `join`), so ordinary events never collide with property names such as `expand`, `task`, `after`, or `done`.

Tasks, timers, watches and children reserve private reply tags (`<name>.done`, `<name>.each`, `<name>.fail`, `<name>.after`, or `<child>.done.<state>`) so pure replay and simulation share one graph. Live actors make state-scoped, visit-bound dispatch (`at(tag)` and live views) primary and gate dynamic dispatch on `attempt(event)`, rejecting reserved or `internal` tags. Renaming an activity changes its recorded replay tags.

### Field propagation and schema boundaries

`state<T>()` trusts the caller. Direct transitions copy the supplied record, including extra enumerable fields, or wrap a primitive in `{ value }`. A mapper selects or transforms fields explicitly. `schema(validator)` validates input through synchronous [Standard Schema v1](https://standardschema.dev/schema) and stores the parsed output. The schema controls unknown keys.

- `state` and `schema` reject non-plain built-ins (`Date`, `Map`, `Set`, `Error`), arrays, functions, and objects with methods at compile time, and guard bound actions and compiled transitions with `plain()` at runtime so object spread cannot silently strip prototype methods.
- `to`, `stay`, `emit`, and `initial` enforce per-arm excess-property checks at compile time, including on non-fresh variables.
- Direct public transitions strip the event tag. A direct task success supplies its result to a trusted row. Other private outcomes need a mapper for required trusted fields. Bare schema destinations on tasks and timers parse the latest source fields. Child completions supply final fields and joins supply `{ [member]: finalState }`.
- Validation runs once per accepted transition before commit or output delivery. Initial states and restored snapshots must already hold parsed output.
- Top-level non-enumerable fields are rejected because object spread drops them (genuine `_history` metadata is tracked via an internal `WeakSet` so it stays non-enumerable without leaking into user keys or allowing forged non-enumerable properties). On `stay`, if a validator clones plain data identically (same prototype, own keys, descriptors, and values), the runtime reuses the prior reference so keyed tasks do not spuriously restart.
- Schema failures throw `ValidationError` on direct sends and route to `onError` on queued or private deliveries. Refusals carry typed business reasons and bypass destination parsing.
- Transitions must finish synchronously; returning a Promise from a validator throws `TypeError` (run async validators via `persist.decode` before dispatch).

### Automatic transitions and activity lifetimes

`when` rules evaluate in declaration order and chain until a state settles; only the final settled state starts work. The accepted step carries a non-enumerable path so `verify` records intermediate edges and the scheduler detects group exits followed by immediate re-entry. Returning to a dataless state throws `RangeError` before commit (excluding `_history` metadata on history-enabled charts); stateful chains cap at 1,000 automatic transitions (`RangeError`).

- Relative timers (`after`), absolute timestamps (`deadline`), and quiet periods (`debounce`) share one timer scheduler. Accepted public events reset `debounce` even on equal-field `stay` updates; private replies do not.
- `batch` evaluates its ID selector once per commit, compares ordered IDs for restarts, runs one service per distinct ID under a shared `AbortController`, and aborts siblings on the first rejection without relying on `AbortSignal.any` ([`tests/batch.test.ts`](../tests/batch.test.ts)).
- `resource` releases its acquired receipt whenever the owning visit ends, its key changes, or the actor pauses or stops. Late acquisitions go straight to release on an independent `AbortSignal`. Release failures report `ReleaseFailed` with a single-use `retry()` callback that must stay outside persisted snapshots.
- On `task`, selecting `input: "field"` also makes that field the default restart key (`Object.is` comparison, missing fields read as `undefined`). Pass an explicit `key` to override, or `key: () => 0` to keep one request for the visit. Omitting both is a type error on a `task`, `resource` or replying `watch` whose data another edge can change, because the late reply would land on data it was not computed from. The check runs only for activities that omit both, and it cannot see tables built from widened or cast types.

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

The actor queues nested sends until the current observers and outputs finish. Synchronous actions return `{ _tag: "queued" }`. [Awaitable actions](work.md) return their promises immediately. At delivery, bound actions re-check visit identity and activity replies re-check activation identity.

```mermaid
flowchart LR
  Input["Send / Reply"] --> Decide["Mapper + schema + work guards and keys"]
  Decide -.->|invalid or throws| AbortCommit["Keep current visit (throw or onError)"]
  Decide -.->|refused or ignored| Result["Return the result"]
  Decide -->|accepted| Publish["Detach old scopes, publish state, abort old work"]
  Publish --> Notify["waitFor -> subscribers -> onOutput -> child done"]
  Notify --> Drain["Drain queued messages"]
  Drain --> StartWork["Start work for surviving state"]
```

The actor checks work guards and restart keys once before committing a transition. The scheduler uses that selection to start work and settle sends. A matching live visit keeps its result, a new visit reserves a promise, a declined guard yields `skipped`, and loss of ownership yields `cancelled`. A direct mapper, schema, guard or key error reaches the caller and preserves the current visit. Queued, worker and observer errors go to `onError`. If `onError` itself throws, the actor finishes notifying remaining observers and starting entry work, then rethrows the reporter error in a microtask.

### Views, groups, and child trees

- Live views (`observe(actor)` and the framework adapters) bundle `state`, strict `send`, tolerant `actions` (unavailable events typed as `?: never`), and declared `children` into one snapshot that updates when state changes, a visit renews, or any child commits. `view.is`, `view.hasChild`, and `Group.matches` narrow a single tag, name or group and return a plain boolean for union arguments. `actor.at` requires a single tag. `view.can` checks own action presence without running mappers.
- React starts `useMachine` on its first committed subscription, survives Strict Mode subscription replay without duplicating requests, keeps SSR and discarded renders cold, and uses `useInsertionEffect` so real unmounts stop synchronously while transient `<Activity>` hides release on a microtask if no subscriber returns.
- `nest(initial, rows)(common)` resolves targets outward into qualified dotted leaf paths so pure replay, verification, and simulation share one flat edge representation. Flat `group(rows, common)` shares `task`, `after`, `watch`, `child`, and `join` lifetimes across member rows without importing `scope.js`.
- `position` and the actor use the same compiled child plans and visit slots. [The shared functions](../src/branches.ts) select children, start work in declaration order, record exits and submit one private reply when the last join member finishes. A reply runs before the next sibling starts. A slot survives a stay or a move inside its owning group, unless its key disappears or its condition becomes false. Keyed views follow the selected order and keep the snapshots of unchanged children.
- A child skips descendant selectors and work guards on an exit claimed by its parent. It commits the exit and delivers its final outputs before the parent processes the completion. A parent refusal leaves the child closed. Pure steps collect completion reasons in `refusals`, and simulations record the refused step.
- An immutable step copies only the changed path. [The live adapter](../src/mount.ts) detaches every departing session before running cleanup. Pausing captures child positions, while stopping discards them. Simulation runs the same sessions and reports startup errors on the command that triggered them.
- `persist.tree` captures active single, conditional, and keyed children plus completed join members synchronously and validates them in one versioned envelope (for both live actors and pure `f.position` trees). Restoring seeds the first visit and partial join results, restarts active tasks and relative delays, preserves absolute deadline timestamps, and skips re-running completed members.

## Verification and simulation limits

- `analyze` checks structural reachability on declared edges without running mappers or guards.
- `verify` explores sampled transitions breadth first, deduplicating states (ignoring `Map`/`Set` insertion order) and checking `transitions` before deduplication. Passing a goal check proves an escape path exists in the sample, not that users or schedulers will take it.
- Pure `verify` and `replay` can deliver both `fail` and `done` to the same visit. `simulate` runs the actor session with pending job and watch handles plus one virtual clock across the whole child tree, enforcing single-settlement and activation-ID checks.
- `explore` searches sampled events, task outcomes, declared `watch` stream samples, child trees, and clock advances breadth first without merging equal states (identical data can hide a spent task or different remaining deadline). Only real I/O and wall-clock Promise scheduling require live actor or integration tests.

## Bundle costs

### What each import includes

`pnpm run size` bundles compiled ESM for ES2022 browsers (`esbuild` 0.28.2, production minification, gzip level 9, framework peers external) and verifies tree-shaking boundaries in both esbuild and Vite (Rolldown).

| Consumer                         | Included modules and boundaries                                                                                                                                                                                                                                 |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `machine` (no activities)        | Compiled rows and bound `next` actions; omits scheduler, validation, groups, children, and actors.                                                                                                                                                              |
| `machine` + `actor` (sync)       | Adds queue, subscriptions, and visit checks; omits views (`view.js`) and the async scheduler.                                                                                                                                                                   |
| `machine` with `task` or `after` | Both use the scheduler. Only `task` adds automatic promise tracking.                                                                                                                                                                                            |
| Trusted `state<Fields>()`        | Separate from `schema`; keeps Standard Schema adapter and `ValidationError` out of trusted bundles.                                                                                                                                                             |
| Optional subpaths                | [`@local/fsm/wait`](workflows.md#observe-a-state-reached-elsewhere), [`@local/fsm/output`](workflows.md#report-a-transition-without-a-caller) and [`@local/fsm/batch`](activities.md#batches-and-automatic-transitions) keep these helpers out of core imports. |
| `child` with `position`          | Includes child declarations, the live adapter and view helpers. A child-only tree omits the actor session and task scheduler.                                                                                                                                   |
| Framework `useActor`             | Observes an existing actor without pulling in actor creation or work scheduling.                                                                                                                                                                                |
| React `useMachine`               | Adds committed-render callback forwarding (`follow.js`); Vue, Svelte, and Solid omit it.                                                                                                                                                                        |
| `@local/fsm/persist`             | `snapshot`, `tree`, `persister`, `asyncPersister`, and `decode` each tree-shake independently; framework adapters never import `persist.js`.                                                                                                                    |

### Entry points and example workloads

Each row measures a separate production bundle. The optional helper rows include both `machine` and `actor`. Brotli uses the Node default settings.

| Import or workload                                   | Minified |     Gzip |   Brotli |
| ---------------------------------------------------- | -------: | -------: | -------: |
| `machine`                                            |  2,540 B |  1,295 B |  1,174 B |
| `machine`, `actor`                                   |  5,163 B |  2,514 B |  2,298 B |
| `machine`, `actor`, `task`                           |  9,400 B |  4,516 B |  4,112 B |
| `machine`, `actor`, `request`                        |  6,654 B |  3,207 B |  2,923 B |
| `machine`, `actor`, `task`, `request`                | 10,350 B |  4,916 B |  4,469 B |
| `machine`, `actor`, `task`, `after`                  | 10,570 B |  5,005 B |  4,539 B |
| `machine`, `actor`, `watch`                          | 11,279 B |  5,204 B |  4,754 B |
| `machine`, `actor`, `waitFor` from `@local/fsm/wait` |  5,687 B |  2,741 B |  2,501 B |
| `machine`, `actor`, `emit` from `@local/fsm/output`  |  5,498 B |  2,644 B |  2,421 B |
| `machine`, `actor`, `batch` from `@local/fsm/batch`  | 10,126 B |  4,802 B |  4,370 B |
| `benchmarks/request.ts`                              |  9,775 B |  4,678 B |  4,260 B |
| Review child via `position`                          | 13,858 B |  5,837 B |  5,326 B |
| Review child via `actor`                             | 13,316 B |  5,875 B |  5,342 B |
| Review child via both APIs                           | 16,277 B |  6,921 B |  6,308 B |
| React `useActor`                                     |  1,144 B |    625 B |    550 B |
| Solid `useActor`                                     |  1,152 B |    623 B |    564 B |
| Svelte `useActor`                                    |  1,272 B |    666 B |    600 B |
| Vue `useActor`                                       |  1,254 B |    680 B |    602 B |
| Solid `machine` + `useMachine`                       |  6,188 B |  2,946 B |  2,687 B |
| Svelte `machine` + `useMachine`                      |  6,224 B |  2,950 B |  2,691 B |
| Vue `machine` + `useMachine`                         |  6,295 B |  2,997 B |  2,735 B |
| React `machine` + `useMachine`                       |  6,860 B |  3,209 B |  2,934 B |
| `examples/auto-save.ts` (incl. Valibot)              | 15,563 B |  6,788 B |  6,223 B |
| `examples/payment.ts` (incl. Valibot)                | 15,899 B |  6,937 B |  6,303 B |
| React autosave editor (incl. Valibot)                | 18,244 B |  7,868 B |  7,151 B |
| React editor with child (incl. Valibot)              | 26,263 B | 10,966 B |  9,953 B |
| All `@local/fsm` core exports                        | 34,410 B | 13,679 B | 12,367 B |
| All `@local/fsm/verify` exports                      | 17,084 B |  6,784 B |  6,160 B |
| `@local/fsm/persist` `snapshot`                      |  5,997 B |  2,302 B |  2,102 B |
| `@local/fsm/persist` `snapshot` + `persister`        |  7,304 B |  2,832 B |  2,572 B |
| All `@local/fsm/persist` exports                     | 12,896 B |  4,575 B |  4,143 B |

The [review child fixture](../scripts/size.mjs) finishes one child and reads the resulting parent state. The size check enforces a 6 KiB gzip limit for either API alone and 7 KiB for both. It also checks the previous gzip sizes of the flat machine, actor, task and timer bundles as upper bounds.

The flat player weighs 3,388 B gzip. The nested player adds 1,037 B for `nest` and `history`. A flat `group` excludes `scope.js`.

### Historical measurements

Run `pnpm run benchmark --baseline` to rebuild `14b14d6`, `c746100`, `e298929`, and `ceb6286` with the current compiler. Cells show minified bytes / gzip level 9 bytes (payment and auto-save include Valibot 1.6.0).

| Consumer            | `14b14d6` (original) | `c746100` (reviewed) | `e298929` (pre-schema) | `ceb6286` (shared overload) | `9e00d86` (children) |      `0bbdc27` |        Current |
| ------------------- | -------------------: | -------------------: | ---------------------: | --------------------------: | -------------------: | -------------: | -------------: |
| Toggle              |        3,400 / 1,512 |        3,205 / 1,474 |          2,801 / 1,402 |               2,848 / 1,432 |        2,925 / 1,472 |  2,976 / 1,524 |  2,646 / 1,347 |
| Toggle with actor   |        9,606 / 4,129 |        6,921 / 3,101 |          5,979 / 2,829 |               6,026 / 2,863 |        6,444 / 3,020 |  5,530 / 2,698 |  5,288 / 2,575 |
| Cancellable request |       11,526 / 4,850 |        8,231 / 3,626 |          7,203 / 3,330 |               7,963 / 3,627 |        7,765 / 3,556 |  9,597 / 4,430 |  9,775 / 4,678 |
| Payment (Valibot)   |       12,432 / 5,148 |        9,871 / 4,233 |          9,241 / 4,100 |              12,397 / 5,208 |       12,988 / 5,453 | 15,677 / 6,626 | 15,899 / 6,937 |
| Auto-save (Valibot) |       12,307 / 5,104 |        9,698 / 4,168 |          8,710 / 3,903 |              12,086 / 5,093 |       12,677 / 5,329 | 15,374 / 6,508 | 15,563 / 6,788 |

The synchronous actor excludes the scheduler. Keyed watches use `family.js`, while keyed children share the selection and completion logic in `branches.js` with ordinary children and joins.

- At `1414534`, browser upload fixtures (React, React DOM, icons, and video assets external) measured 1,540 gzip for pure upload (target 1,228), 2,717 for upload actor (target 2,560), 4,254 for React upload (target 4,096), and 8,808 for four combined React components (target 7,168).

### Authoring cost

`node scripts/authoring.mjs --baseline` counts non-whitespace characters across the complete `payment` and `auto-save` modules (imports, services, and outputs included). Inferred tables (`examples/`) take 2,242 combined characters and 7,213 gzip bytes. Explicit contract tables (`benchmarks/table-*`) take 2,399 characters and 5,611 gzip bytes.

| Field declaration style           | Payment | Auto-save | Combined |
| --------------------------------- | ------: | --------: | -------: |
| Descriptors `14b14d6`             |   1,262 |       824 |    2,086 |
| Projectors `c746100`              |   1,249 |       930 |    2,179 |
| String helper `e298929`           |   1,153 |       849 |    2,002 |
| Shared `state` overload `ceb6286` |   1,189 |       950 |    2,139 |
| Automatic task promises (current) |   1,293 |       949 |    2,242 |

### Type checking cost

[`benchmarks/types.ts`](../benchmarks/types.ts) declares a search machine, starts an actor and matches its view. `pnpm run consumer` counts its type instantiations against the packed declarations with `skipLibCheck`, and fails when a compiler exceeds its budget. TypeScript 7 counts with `--singleThreaded`, since parallel checkers repeat work.

| Compiler       | `f25379a` | Current | Budget |
| -------------- | --------: | ------: | -----: |
| TypeScript 5.9 |    57,076 |  17,224 | 17,900 |
| TypeScript 6.0 |    57,557 |  17,435 | 17,900 |
| TypeScript 7.0 |    65,679 |  16,704 | 17,400 |

TypeScript compares every member of a generic type twice per parameter to learn how it varies. For `Machine`, that expanded the `next` cursor for machines no app declares. `Machine`, `Next`, `Actor` and `Actions` now carry variance modifiers and leave one cheap parameter measured. That parameter keeps the comparison inconclusive, so assigning a machine or actor to a wider type still compares members.

The first actor created from a nested machine adds about 11,000 instantiations per program. A nested chart extends `Machine`, so the compiler infers through its members and measures `Next`.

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
