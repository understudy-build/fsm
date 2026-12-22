# Design and bundle costs

This document records why the library works the way it does and what it costs. To use it, start with the [guides](../README.md#guides).

The machine decides whether an event can change state. The actor decides whether the caller or worker still owns the active visit. They are separate because the state alone cannot tell: a second search for the same city produces the same state and data as the first, yet the first response must never overwrite the second.

| Question                         | Governing mechanism                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Which data and events are legal? | Active state and its schema. A [quote](../examples/quote.ts) cannot check out before pricing.                                              |
| Is a captured send still valid?  | Visit identity. Re-entering the same state starts a new visit and makes earlier sends stale.                                               |
| Should async work restart?       | Owner scope and restart key. Changing teams replaces permissions while keeping profile alive.                                              |
| Does work survive unmount?       | The owner. An actor runs until `stop()`. A framework hook stops on unmount. `run: "observed"` and `onUnsubscribe` cover the cases between. |

## Transition model

### Unified table syntax

Flat, nested and explicit-contract machines compile from one row format. A row entry that holds a private declaration symbol is an activity. Anything else is an event, so an event can be called `task`, `after` or `done`.

Tasks, timers, watches and children reserve private reply names (`<name>.done`, `<name>.each`, `<name>.fail`, `<name>.after`, or `<child>.done.<state>`) so pure replay and simulation share one graph. Actors reject these names from outside. Renaming an activity changes its reply names in recorded traces.

### One shape per concept

| Concept                               | Shape                                                                                   |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| State                                 | `{ state, data }`, plus `history` when a machine uses `f.history`                       |
| Event, in a step, a trace or a sample | `{ type, data }`, or the bare name when there is no data                                |
| Step                                  | The new state with `status`, `kind` and `outputs`, or `{ status, reason }` when refused |
| Task result                           | `{ status, value }`, `{ status, error }` or `{ status }`                                |
| Codec or storage result               | `{ status, value }` or a failure `status` with its details                              |

The name and the data never share an object, so a state's data can be a string, a list or a class instance, and no field name is reserved. The library never looks inside data to decide what it is: `f.refuse`, `f.skip` and `emit` return values carrying a private symbol. A task result that no mapper touched is stored as data even if the service returned one of those values.

A discriminant inside your data is yours. `f.match` and a task's `match` read the field named by `by`, and there is no default, because the library cannot tell a tag from an ordinary string field.

### Data propagation and schema boundaries

The guides cover [trusted data](api.md#choose-what-enters-state) and [schemas](persistence.md#validate-state-fields).

- Data is stored by reference and never copied, frozen or made `Readonly` in types, because each would break class instances. Mutating it in place is possible in JavaScript and skips subscribers and restart keys, so return new data from a mapper. Declare fields `readonly` to have TypeScript enforce that.
- `to`, `stay` and `emit` enforce per-arm excess-property checks at compile time, including on non-fresh variables. The check covers plain records: a type with methods, such as `ReadonlyMap` or a class, accepts any subtype.
- Data that no mapper touches follows the same rule: sends, `next`, `step`, `attempt`, `can`, starting data and the results of tasks whose `done` is a bare name. A parameter infers the type of its argument and then checks it against the declared type, so completions and object literals behave as they would for a plain parameter. A schema row is exempt, because its validator decides. So is `simulate(...).job(name).resolve(value)`, which checks the value against the declared type only.
- `f.machine` rejects a state that no path from `initial` or `starts` enters. Looking for an incoming edge alone would accept two dead states that point at each other. The check is a type, so it adds no bytes to a bundle. It runs once the rest of the table is valid, takes one step per edge of the longest path, and accepts the remaining states after 900 steps, before the compiler's own limit. `f.history` counts every leaf of its group as reached, like `check.analyze`. A table with open names, such as ``Record<`room-${number}`, ...>``, is not checked for those names.
- An actor's `initial` and a restored snapshot can enter a state that no edge does, and the machine cannot see either. `starts` declares it. The alternative, a check in `f.actor`, would report the state far from the table and miss a snapshot.
- A direct transition stores the data of its event. A direct task success supplies its result to a trusted row. Other private outcomes need a mapper for required trusted data. Bare schema destinations on tasks and timers parse the latest source data. Child completions supply their final data and joins supply `{ [member]: data }`.
- Mappers receive data only. A handler shared by a group cannot see which leaf it runs in: give the leaves their own handlers when the answer differs.
- On `stay`, if a validator clones plain data identically (same prototype, own keys, descriptors, and values), the runtime reuses the prior reference, for the whole value or field by field, so keyed tasks do not restart without cause.

### Automatic transitions and activity lifetimes

The accepted step carries the path of its `when` rules under a private symbol, so `verify` records the intermediate edges and the scheduler notices a group that was left and re-entered in one step.

- `after`, `deadline` and `debounce` share one timer scheduler.
- `batch` runs under one `AbortController` instead of `AbortSignal.any`, which older browsers lack.
- `resource` releases on a separate `AbortSignal`, because the visit that acquired the receipt has already been aborted.
- `task`, `resource` and a replying `watch` [need `input` or `key`](work.md#declare-input-or-key-when-the-data-can-change) when another edge can change their data. The type check runs only for activities that omit both, which keeps it cheap for the others.

| Input while active              | Visit effect         | Work effect                                                                                                           |
| ------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Progress update                 | `stay`               | Keeps active request and original timeout.                                                                            |
| New query or retry              | `to("loading", ...)` | Aborts old request and starts a new visit, even with identical fields.                                                |
| Switch key in a session         | `stay` with new key  | Replaces only the keyed activity; keeps unkeyed siblings alive.                                                       |
| Edit during auto-save           | `stay`               | Finishes current write and retains only the latest queued text.                                                       |
| Write finishes with queued text | `to("saving", ...)`  | Starts a new visit even for identical text; a paused `run: "observed"` actor waits for a reader.                      |
| Last reader leaves              | Preserves visit      | None. With `run: "observed"`, cancels ordinary work; tasks with `onUnsubscribe: "finish"` complete the current reply. |
| Explicit `stop()`               | Revokes all handles  | Aborts everything including finishing tasks; the last state stays readable.                                           |

A state cannot name itself as a bare destination. The name reads like an update but restarts the state's work, and an edit that aborts a save compiles and passes a quick test. `stay()` and `to(name)` cost a few characters more and say which one is meant. A group's shared events keep bare names, since they usually arrive from another member.

### Commit and delivery order

The actor queues nested sends until the current observers and outputs finish. At delivery, a send re-checks visit identity and an activity reply re-checks activation identity.

A step is a plain object: it has no `then`, can be cloned or logged, and keeps `tasks` and `settled` out of enumeration. A send therefore returns the same step whether or not its destination declares tasks, so adding a task to a state changes no caller. The task names on offer are those of every state the event can lead to, known at compile time, and a promise never rejects.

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

The actor checks work guards and restart keys once before committing a transition. The scheduler uses that selection to start work and settle sends. A matching live visit keeps its result, a new visit settles the promises of the send, a declined guard yields `skipped`, and loss of ownership yields `cancelled`. A direct mapper, schema, guard or key error reaches the caller and preserves the current visit. Queued, worker and observer errors go to `onError`. So does a failure that a `fail` route handles: the route chooses a state and may drop the cause, and storing it in every failure state would burden machines that never show it. That report is silent without a handler, because the machine has already dealt with the failure. If `onError` itself throws, the actor finishes notifying remaining observers and starting entry work, then rethrows the reporter error in a microtask.

### Actor lifetime

`f.actor` starts its work before it returns, so nobody can forget to start it. The cost: a callback that fires during creation, such as `onOutput`, cannot use the variable the actor is about to be assigned to. Framework hooks own an unstarted session instead, because a discarded render must not start work.

### Views, groups, and child trees

- A live view (`actor.view`, `observe(actor)` and the framework adapters) bundles `state`, `data`, `send` and declared `children` into one snapshot that updates when state changes, a visit renews, or any child commits. One commit always returns the same view. In a union of states, `send` types an event that some states lack as optional, so one property serves both narrowed and shared controls. `view.is`, `view.hasChild`, and `Group.matches` narrow a single name or group and return a plain boolean for union arguments. `view.can` checks own event presence without running mappers.
- React starts `useMachine` on its first committed subscription, survives Strict Mode subscription replay without duplicating requests, keeps SSR and discarded renders cold, and uses `useInsertionEffect` so real unmounts stop synchronously while transient `<Activity>` hides release on a microtask if no subscriber returns.
- Both kinds of group sit under a key of the state table and compile to one flat edge representation for pure replay, verification, and simulation. They share the lifetimes of tasks, timers, watches, children and joins, the membership test at `machine.groups`, and the rule that a local handler wins. They differ in naming. `group(rows, common)` keeps names and targets as written, so grouping existing states changes no snapshot. `nest(initial, rows)(common)` prefixes names with its key and resolves targets outward, which lets two groups reuse a name and makes the group a destination with history.
- State and group names share one space, checked in types and again when the machine is created. Spreading a group's rows into the table would let a later row replace an earlier one without an error.
- The table entry carries its own compiler, so `machine` imports neither `group.js` nor `scope.js`, and `group` does not import `scope.js`. A flat group that contains a `nest` hands the whole table to the compiler of that `nest`.
- `position` and the actor use the same compiled child plans and visit slots. [The shared functions](../src/branches.ts) select children, start work in declaration order, record exits and submit one private reply when the last join member finishes. A reply runs before the next sibling starts. A slot survives a stay or a move inside its owning group, unless its key disappears or its condition becomes false. Keyed views follow the selected order and keep the snapshots of unchanged children.
- A child skips descendant selectors and work guards on an exit claimed by its parent. It commits the exit and delivers its final outputs before the parent processes the completion. A parent refusal leaves the child closed. Pure steps collect completion reasons in `refusals`, and simulations record the refused step.
- An immutable step copies only the changed path. [The live adapter](../src/mount.ts) detaches every departing session before running cleanup. Pausing captures child positions, while stopping closes them. Simulation runs the same sessions and reports startup errors on the command that triggered them.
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
| `machine` (no activities)        | Compiled rows and bound `next` steps; omits scheduler, validation, groups, children, and actors.                                                                                                                                                                |
| `machine` + `actor` (sync)       | Adds queue, subscriptions, visit checks and the live view; omits the async scheduler.                                                                                                                                                                           |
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
| `machine`                                            |  2,711 B |  1,351 B |  1,238 B |
| `machine`, `actor`                                   |  6,448 B |  3,042 B |  2,767 B |
| `machine`, `actor`, `task`                           | 10,805 B |  5,023 B |  4,569 B |
| `machine`, `actor`, `request`                        |  7,751 B |  3,602 B |  3,264 B |
| `machine`, `actor`, `task`, `request`                | 11,564 B |  5,317 B |  4,851 B |
| `machine`, `actor`, `task`, `after`                  | 11,970 B |  5,516 B |  5,009 B |
| `machine`, `actor`, `watch`                          | 12,777 B |  5,762 B |  5,249 B |
| `machine`, `actor`, `waitFor` from `@local/fsm/wait` |  6,999 B |  3,274 B |  2,986 B |
| `machine`, `actor`, `emit` from `@local/fsm/output`  |  6,762 B |  3,149 B |  2,862 B |
| `machine`, `actor`, `batch` from `@local/fsm/batch`  | 11,571 B |  5,312 B |  4,841 B |
| `benchmarks/request.ts`                              | 11,134 B |  5,159 B |  4,708 B |
| Review child via `position`                          | 13,355 B |  5,650 B |  5,174 B |
| Review child via `actor`                             | 13,939 B |  6,103 B |  5,592 B |
| Review child via both APIs                           | 16,839 B |  7,129 B |  6,490 B |
| React `useActor`                                     |    522 B |    325 B |    284 B |
| Solid `useActor`                                     |    527 B |    324 B |    286 B |
| Svelte `useActor`                                    |    647 B |    369 B |    326 B |
| Vue `useActor`                                       |    629 B |    382 B |    336 B |
| Solid `machine` + `useMachine`                       |  6,760 B |  3,177 B |  2,879 B |
| Svelte `machine` + `useMachine`                      |  6,796 B |  3,182 B |  2,894 B |
| Vue `machine` + `useMachine`                         |  6,865 B |  3,226 B |  2,937 B |
| React `machine` + `useMachine`                       |  7,430 B |  3,433 B |  3,119 B |
| `examples/auto-save.ts` (incl. Valibot)              | 16,805 B |  7,243 B |  6,636 B |
| `examples/payment.ts` (incl. Valibot)                | 17,146 B |  7,378 B |  6,744 B |
| React autosave editor (incl. Valibot)                | 18,652 B |  8,017 B |  7,291 B |
| React editor with child (incl. Valibot)              | 27,025 B | 11,221 B | 10,184 B |
| All `@local/fsm` core exports                        | 33,574 B | 13,421 B | 12,147 B |
| All `@local/fsm/verify` exports                      | 18,354 B |  7,253 B |  6,560 B |
| `@local/fsm/persist` `snapshot`                      |  4,894 B |  2,007 B |  1,815 B |
| `@local/fsm/persist` `snapshot` + `persister`        |  6,399 B |  2,595 B |  2,352 B |
| All `@local/fsm/persist` exports                     | 11,872 B |  4,368 B |  3,936 B |

The [review child fixture](../scripts/size.mjs) finishes one child and reads the resulting parent state. The size check enforces a 6 KiB gzip limit for either API alone and 7 KiB for both. It also sets an upper bound on the gzip size of each flat machine, actor, task and timer bundle.

The flat player weighs 3,660 B gzip. The nested player adds 724 B for `nest` and `history`. A flat `group` excludes `scope.js`.

### Historical measurements

The benchmark consumers use the current API, so the earlier columns are recorded results. Check out `89c0cd5` and run `pnpm run benchmark --baseline` there to rebuild the first four. Cells show minified bytes / gzip level 9 bytes (payment and auto-save include Valibot 1.6.0).

| Consumer            | `14b14d6` (original) | `c746100` (reviewed) | `e298929` (pre-schema) | `ceb6286` (shared overload) | `9e00d86` (children) |      `0bbdc27` |        Current |
| ------------------- | -------------------: | -------------------: | ---------------------: | --------------------------: | -------------------: | -------------: | -------------: |
| Toggle              |        3,400 / 1,512 |        3,205 / 1,474 |          2,801 / 1,402 |               2,848 / 1,432 |        2,925 / 1,472 |  2,976 / 1,524 |  2,811 / 1,405 |
| Toggle with actor   |        9,606 / 4,129 |        6,921 / 3,101 |          5,979 / 2,829 |               6,026 / 2,863 |        6,444 / 3,020 |  5,530 / 2,698 |  6,556 / 3,097 |
| Cancellable request |       11,526 / 4,850 |        8,231 / 3,626 |          7,203 / 3,330 |               7,963 / 3,627 |        7,765 / 3,556 |  9,597 / 4,430 | 11,134 / 5,159 |
| Payment (Valibot)   |       12,432 / 5,148 |        9,871 / 4,233 |          9,241 / 4,100 |              12,397 / 5,208 |       12,988 / 5,453 | 15,677 / 6,626 | 17,146 / 7,378 |
| Auto-save (Valibot) |       12,307 / 5,104 |        9,698 / 4,168 |          8,710 / 3,903 |              12,086 / 5,093 |       12,677 / 5,329 | 15,374 / 6,508 | 16,805 / 7,243 |

The synchronous actor excludes the scheduler. Of its size, about 235 gzip bytes are the live view and 100 are the task promises on each step. Keyed watches use `family.js`, while keyed children share the selection and completion logic in `branches.js` with ordinary children and joins.

### Authoring cost

`node scripts/authoring.mjs --baseline` counts non-whitespace characters across the complete `payment` and `auto-save` modules (imports, services, and outputs included). Inferred tables (`examples/`) take 2,241 combined characters and 7,657 gzip bytes. Explicit contract tables (`benchmarks/table-*`) take 2,382 characters and 6,108 gzip bytes.

| Field declaration style           | Payment | Auto-save | Combined |
| --------------------------------- | ------: | --------: | -------: |
| Descriptors `14b14d6`             |   1,262 |       824 |    2,086 |
| Projectors `c746100`              |   1,249 |       930 |    2,179 |
| String helper `e298929`           |   1,153 |       849 |    2,002 |
| Shared `state` overload `ceb6286` |   1,189 |       950 |    2,139 |
| Automatic task promises `89c0cd5` |   1,293 |       949 |    2,242 |
| Separate state data (current)     |   1,270 |       971 |    2,241 |

### Type checking cost

[`benchmarks/types.ts`](../benchmarks/types.ts) declares a search machine, starts an actor and matches its view. `pnpm run consumer` counts its type instantiations against the packed declarations with `skipLibCheck`, and fails when a compiler exceeds its budget. TypeScript 7 counts with `--singleThreaded`, since parallel checkers repeat work.

| Compiler       | `f25379a` | Current | Budget |
| -------------- | --------: | ------: | -----: |
| TypeScript 5.9 |    57,076 |  14,442 | 15,500 |
| TypeScript 6.0 |    57,557 |  14,527 | 15,600 |
| TypeScript 7.0 |    65,679 |  14,233 | 15,400 |

TypeScript compares every member of a generic type twice per parameter to learn how it varies. For `Machine`, that expanded the `next` cursor for machines no app declares. `Machine`, `Next`, `Actor` and `Actions` now carry variance modifiers and leave one cheap parameter measured. That parameter keeps the comparison inconclusive, so assigning a machine or actor to a wider type still compares members. `observe` and the `useActor` hooks infer from the type of `actor.view` alone, which spares the compiler from taking the whole actor type apart to rebuild the same view.

Against the same player written as plain rows, one flat group adds about 7,000 instantiations and one `nest` about 9,000. Groups travel in a type parameter of `Machine`: a chart type that extended `Machine` made the compiler infer an actor through every member. The checks on a table are mapped over its keys, so a table without groups never evaluates the checks for groups.

## Design comparisons

Source, tests, adapters, and packaging started from local Turn v1 revision `98964e1` and evolved independently; no external application has been migrated. Paths below are relative to the original `understudy-build` workspace.

| Prior prototype                                                             | Kept                                                                                                                   | Trade-off accepted                                                                                                             |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `turn-v1/src/edge.ts`, `machine.ts`, `verify.ts`                            | One static target per branch; joint narrowing of source, event, result, refusal, and output; private replay events.    | Literal tables must survive inference (`Model` at generic boundaries, `ActorOf<typeof model>` at concrete sites).              |
| `turn-v2/src/model.ts`, `run.ts`                                            | Editor completion of legal next methods; visit-bound live actions.                                                     | Keep methods on a separate view rather than attaching them to serializable state snapshots.                                    |
| `waystate/src/machine.ts`, `run.ts`                                         | Actions bound to a visit; reusable pure input branching.                                                               | Separate `skip` from `refuse` so business refusals stop ordered fallback chains.                                               |
| `mini-fsm/src/actor.ts`, `tests/core/invoke.test.ts`                        | Finish an active mutation on unmount and pause the next; typed outputs, schema boundaries, and optional UI adapters.   | Drop redundant row-level target lists; distinguish accepted no-ops from refusals explicitly instead of via reference equality. |
| `detent/src/tasks.ts`, `actor.ts`                                           | Tasks reporting events or releasing resources; unified timeout and reply path.                                         | Do not auto-restart streams on every state change (avoids reconnect loops when stream messages update state).                  |
| `detent-v2/src/actor.ts`, `explore.ts`, `simulate.ts`                       | Independent work tracking, spent settled jobs, deterministic virtual time, and goal-reachability checks.               | Keep declared graph edges explicit instead of deriving graphs solely from samples.                                             |
| `stator/src/actor.ts`, `examples/session.ts`                                | Shared scopes owning connections across states; narrowed state reads and typed `waitFor`.                              | Explicit membership instead of parsing dots in flat state names; private replies off the public actor.                         |
| `latch/src/transitions.ts`, `graph.ts`, `actor.ts`                          | Structural graph inspection without executing mappers; shared test clock; release of late-acquired resources.          | Keep flat models free of layered parent-data and LCA-exit overhead.                                                            |
| `latch-v2/src/actor.ts`, `clock.ts`, `tests/hostile.test.ts`                | Separate `stay` from re-entry; single serialized send queue; explicit exception and cancellation tests.                | Keep nested groups and history behind explicit `nest`/`history` imports; prefer child machines for independent work.           |
| `openfacts/packages/machine/src/Machine.ts`, `apps/web/src/explore/drag.ts` | Re-check ownership at mailbox delivery; separate outputs from state; distinct contracts for streams vs one-shot tasks. | Expose ignored attempts rather than forcing every row to list every ignored event; no Effect runtime requirement.              |
