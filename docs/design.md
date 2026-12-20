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

Each activity reserves deterministic private outcome tags (`<name>.done`, `<name>.each`, `<name>.fail`, `<name>.after`, or `<child>.done.<state>`) so pure replay and simulation share one graph. Live actors make state-scoped, visit-bound dispatch (`at(tag)` and live views) primary and gate dynamic dispatch on `attempt(event)`, rejecting reserved or `internal` tags. Renaming an activity changes its recorded replay tags.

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

Nested dispatches return `{ _tag: "queued" }` so earlier observers and outputs finish first. At delivery, bound actions re-check visit identity and activity replies re-check activation identity.

```mermaid
flowchart LR
  Input["Send / Reply"] --> Decide["Mapper + schema + work guards and keys"]
  Decide -.->|invalid or throws| AbortCommit["Keep current visit (throw or onError)"]
  Decide -.->|refused or ignored| StepHook["onStep only"]
  Decide -->|accepted| Publish["Detach old scopes, publish state, abort old work"]
  Publish --> Notify["waitFor -> onStep -> subscribers -> onOutput -> child done"]
  Notify --> Drain["Drain queued messages"]
  Drain --> StartWork["Start work for surviving state"]
```

The actor checks work guards and restart keys once before committing a transition. A direct mapper, schema, guard or key error reaches the caller and preserves the current visit. Queued, worker and observer errors go to `onError`. If `onError` itself throws, the actor finishes notifying remaining observers and starting entry work, then rethrows the reporter error in a microtask.

### Views, groups, and child trees

- Live views (`observe(actor)` and the framework adapters) bundle `state`, strict `send`, tolerant `actions` (unavailable events typed as `?: never`), and declared `children` into one snapshot that updates when state changes, a visit renews, or any child commits. `view.is`, `view.hasChild`, and `Group.matches` narrow a single tag, name or group and return a plain boolean for union arguments. `actor.at` requires a single tag. `view.can` checks own action presence without running mappers.
- React starts `useMachine` on its first committed subscription, survives Strict Mode subscription replay without duplicating requests, keeps SSR and discarded renders cold, and uses `useInsertionEffect` so real unmounts stop synchronously while transient `<Activity>` hides release on a microtask if no subscriber returns.
- `nest(initial, rows)(common)` resolves targets outward into qualified dotted leaf paths so pure replay, verification, and simulation share one flat edge representation. Flat `group(rows, common)` shares `task`, `after`, `watch`, `child`, and `join` lifetimes across member rows without importing `scope.js`.
- `position` and the actor use the same compiled child plans and visit slots. [The shared functions](../src/branches.ts) select children, start work in declaration order, record exits and submit one private reply when the last join member finishes. A reply runs before the next sibling starts. A slot survives a stay or a move inside its owning group, unless its key disappears or its condition becomes false. Keyed views follow the selected order and keep the snapshots of unchanged children.
- A child skips descendant selectors and work guards on an exit claimed by its parent. It commits the exit and delivers its final outputs before the parent processes the completion. A parent refusal leaves the child closed. Pure steps collect completion reasons in `refusals`, and actors report each refusal through `onStep`.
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

| Consumer                         | Included modules and boundaries                                                                                                                                            |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `machine` (no activities)        | Compiled rows and bound `next` actions; omits scheduler, validation, groups, children, and actors.                                                                         |
| `machine` + `actor` (sync)       | Adds queue, subscriptions, and visit checks; omits views (`view.js`) and the async scheduler.                                                                              |
| `machine` with `task` or `after` | Pulls in only the imported activity compiler and shared scheduler.                                                                                                         |
| Trusted `state<Fields>()`        | Separate from `schema`; keeps Standard Schema adapter and `ValidationError` out of trusted bundles.                                                                        |
| Optional features                | `when`, `deadline`/`debounce`, `resource`, `batch`, `watch`, `emit`, `waitFor`, `observe`, `position`, `group`, `nest`/`history`, and `child` each tree-shake when unused. |
| `child` with `position`          | Includes child declarations, the live adapter and view helpers. A child-only tree omits the actor session and task scheduler.                                              |
| Framework `useActor`             | Observes an existing actor without pulling in actor creation or work scheduling.                                                                                           |
| React `useMachine`               | Adds committed-render callback forwarding (`follow.js`); Vue, Svelte, and Solid omit it.                                                                                   |
| `@local/fsm/persist`             | `snapshot`, `tree`, `persister`, `asyncPersister`, and `decode` each tree-shake independently; framework adapters never import `persist.js`.                               |

### Entry points and example workloads

All sizes are browser ES2022 ESM in bytes (`esbuild` 0.28.2, minified, gzip level 9, default Brotli, framework peers external).

| Import or workload                            | Minified |     Gzip |   Brotli |
| --------------------------------------------- | -------: | -------: | -------: |
| `machine`                                     |  3,037 B |  1,514 B |  1,349 B |
| `machine`, `actor`                            |  5,633 B |  2,689 B |  2,427 B |
| `machine`, `actor`, `task`                    |  9,821 B |  4,451 B |  4,031 B |
| `machine`, `actor`, `task`, `after`           | 11,073 B |  4,939 B |  4,452 B |
| `machine`, `actor`, `watch`                   | 12,350 B |  5,404 B |  4,894 B |
| `benchmarks/request.ts`                       | 10,205 B |  4,618 B |  4,195 B |
| Review child via `position`                   | 14,758 B |  6,135 B |  5,587 B |
| Review child via `actor`                      | 14,146 B |  6,106 B |  5,537 B |
| Review child via both APIs                    | 17,129 B |  7,129 B |  6,500 B |
| React `useActor`                              |  1,144 B |    625 B |    550 B |
| Solid `useActor`                              |  1,152 B |    624 B |    550 B |
| Svelte `useActor`                             |  1,272 B |    667 B |    595 B |
| Vue `useActor`                                |  1,254 B |    682 B |    599 B |
| Solid `machine` + `useMachine`                |  6,658 B |  3,114 B |  2,817 B |
| Svelte `machine` + `useMachine`               |  6,694 B |  3,119 B |  2,827 B |
| Vue `machine` + `useMachine`                  |  6,763 B |  3,162 B |  2,862 B |
| React `machine` + `useMachine`                |  7,361 B |  3,384 B |  3,061 B |
| `examples/auto-save.ts` (incl. Valibot)       | 16,065 B |  6,691 B |  6,082 B |
| `examples/payment.ts` (incl. Valibot)         | 16,368 B |  6,825 B |  6,204 B |
| React autosave editor (incl. Valibot)         | 18,768 B |  7,801 B |  7,097 B |
| React editor with child (incl. Valibot)       | 26,874 B | 10,848 B |  9,837 B |
| All `@local/fsm` core exports                 | 36,553 B | 13,887 B | 12,628 B |
| All `@local/fsm/verify` exports               | 17,100 B |  6,735 B |  6,075 B |
| `@local/fsm/persist` `snapshot`               |  5,997 B |  2,300 B |  2,121 B |
| `@local/fsm/persist` `snapshot` + `persister` |  7,315 B |  2,840 B |  2,597 B |
| All `@local/fsm/persist` exports              | 12,907 B |  4,582 B |  4,147 B |

The [review child fixture](../scripts/size.mjs) finishes one child and reads the resulting parent state. The size check enforces a 6 KiB gzip limit for either API alone and 7 KiB for both. It also checks the previous gzip sizes of the flat machine, actor, task and timer bundles as upper bounds.

The flat player weighs 3,591 B gzip. The nested player adds 1,002 B for `nest` and `history`. A flat `group` excludes `scope.js`.

### Historical measurements

Run `pnpm run benchmark --baseline` to rebuild `14b14d6`, `c746100`, `e298929`, and `ceb6286` with the current compiler. Cells show minified bytes / gzip level 9 bytes (payment and auto-save include Valibot 1.6.0).

| Consumer            | `14b14d6` (original) | `c746100` (reviewed) | `e298929` (pre-schema) | `ceb6286` (shared overload) | `9e00d86` (children) |      `0bbdc27` |        Current |
| ------------------- | -------------------: | -------------------: | ---------------------: | --------------------------: | -------------------: | -------------: | -------------: |
| Toggle              |        3,400 / 1,512 |        3,205 / 1,474 |          2,801 / 1,402 |               2,848 / 1,432 |        2,925 / 1,472 |  2,976 / 1,524 |  3,138 / 1,565 |
| Toggle with actor   |        9,606 / 4,129 |        6,921 / 3,101 |          5,979 / 2,829 |               6,026 / 2,863 |        6,444 / 3,020 |  5,530 / 2,698 |  5,749 / 2,744 |
| Cancellable request |       11,526 / 4,850 |        8,231 / 3,626 |          7,203 / 3,330 |               7,963 / 3,627 |        7,765 / 3,556 |  9,597 / 4,430 | 10,199 / 4,615 |
| Payment (Valibot)   |       12,432 / 5,148 |        9,871 / 4,233 |          9,241 / 4,100 |              12,397 / 5,208 |       12,988 / 5,453 | 15,677 / 6,626 | 16,346 / 6,826 |
| Auto-save (Valibot) |       12,307 / 5,104 |        9,698 / 4,168 |          8,710 / 3,903 |              12,086 / 5,093 |       12,677 / 5,329 | 15,374 / 6,508 | 16,043 / 6,693 |

The synchronous actor excludes the scheduler. Keyed watches use `family.js`, while keyed children share the selection and completion logic in `branches.js` with ordinary children and joins.

- At `1414534`, browser upload fixtures (React, React DOM, icons, and video assets external) measured 1,540 gzip for pure upload (target 1,228), 2,717 for upload actor (target 2,560), 4,254 for React upload (target 4,096), and 8,808 for four combined React components (target 7,168).

### Authoring cost

`node scripts/authoring.mjs --baseline` counts non-whitespace characters across the complete `payment` and `auto-save` modules (imports, services, and outputs included). Inferred tables (`examples/`) take 2,142 combined characters (1,190 payment + 952 auto-save; 7,100 combined gzip bytes) versus 2,299 characters for explicit contract tables (`benchmarks/table-*`; 5,553 combined gzip bytes).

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
