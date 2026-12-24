# Design and bundle costs

This document records why the library works the way it does and what it costs. To use it, start with the [guides](../README.md#beyond-the-core).

A **visit** is one stay in a state, from the moment it is entered until it is left or entered again. The machine decides whether an event can change state. The actor decides whether the caller or worker belongs to the current visit. They are separate because the state alone cannot tell: a second search for the same city produces the same state and data as the first, yet the first response must never overwrite the second.

| Question                         | Governing mechanism                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Which data and events are legal? | Active state and its schema. A [quote](../examples/quote.ts) cannot check out before pricing.                                              |
| Is a captured send still valid?  | Visit identity. Re-entering the same state starts a new visit and makes earlier sends stale.                                               |
| Should async work restart?       | Owner scope and restart key. Changing teams replaces permissions while keeping profile alive.                                              |
| Does work survive unmount?       | The owner. An actor runs until `stop()`. A framework hook stops on unmount. `run: "observed"` and `onUnsubscribe` cover the cases between. |

## What the core exports

`@understudy-build/fsm` holds what an app needs to build one async screen. The test for an export: the [examples](../examples) and guides use it while solving some other problem. `schema` passes, because auto-save and payment both parse a form. `group` does not: every example that uses it is about sharing states.

| Import                             | Holds                                                                                                                    | The reader's problem                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| `@understudy-build/fsm`            | `machine`, `data`, `returns`, `discard`, `on`, `schema`, `to`, `stay`, `refuse`, `skip`, `run`, `task`, `after`, `actor` | Build a screen that loads and saves             |
| `@understudy-build/fsm/activities` | `watch`, `batch`, `resource`, `deadline`, `debounce`                                                                     | Run work that `task` and `after` do not cover   |
| `@understudy-build/fsm/workflow`   | `when`, `waitFor`, `emit`, `match`                                                                                       | Follow work across several states, or report it |
| `@understudy-build/fsm/compose`    | `group`, `nest`, `history`, `child`, `join`, `parallel`, `position`, `observe`                                           | Build a machine from states or machines         |

An error lives beside the function that raises it: `ValidationError` and `FeedbackLoop` in the core, `ReleaseFailed` in `activities`, `Stopped` in `workflow`. The core exports the type `Emission` although `emit` is in `workflow`, because every step names it and a module that exports an actor must be able to write its declarations.

## Transition model

### Unified table syntax

Flat, nested and explicit-contract machines compile from one row format. A row entry that holds a private declaration symbol is an activity. Anything else is an event, so an event can be called `task`, `after` or `done`.

Tasks, timers, watches and children reserve private reply names (`<name>.done`, `<name>.each`, `<name>.fail`, `<name>.after`, or `<child>.done.<state>`) so pure replay and simulation share one graph. Actors reject these names from outside. Renaming an activity changes its reply names in recorded traces.

### One shape per concept

| Concept                               | Shape                                                                                   |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| State                                 | `{ state, data }`, plus `history` when a machine uses `history`                         |
| Event, in a step, a trace or a sample | `{ type, data }`, or the bare name when there is no data                                |
| Step                                  | The new state with `status`, `kind` and `outputs`, or `{ status, reason }` when refused |
| Task result                           | `{ status, value }`, `{ status, error }` or `{ status }`                                |
| Codec or storage result               | `{ status, value }` or a failure `status` with its details                              |

The name and the data never share an object, so a state's data can be a string, a list or a class instance, and no field name is reserved. The library never looks inside your data to decide what it is (the data of a state with regions is its own record of their snapshots): `f.refuse`, `f.skip` and `emit` return values carrying a private symbol. A task result that no mapper touched is stored as data even if the service returned one of those values.

A discriminant inside your data is yours. `match` and a task's `match` read the field named by `by`, and there is no default, because the library cannot tell a tag from an ordinary string field.

### Declare data once

`f.data<T>` is a TypeScript instantiation expression. Each use shares one runtime value. Its type carries `T` to the row or task that consumes it. A terminal row needs only the declaration. `f.on(declaration, events)` adds handlers while TypeScript infers their names and parameter types. A tuple also makes a short row, but TypeScript lost the source type inside nested mappers in that design.

`f.run(fn, options)` binds a default task by name. The actor resolves it when opening a session. `f.task(options)` leaves that binding to the caller. Required services are checked throughout a tree, including children that have yet to start. A simulation supplies its own outcomes and never invokes the default.

The compiler resolves names inside groups before it infers data. Each plain destination combines the values that can reach it from mapped transitions, typed tasks, watches, child exits and joins. When no incoming value supplies the data, the state must satisfy the parameters of all its `f.run` services. A named input contributes one required field. The compiler takes the intersection across services and preserves any union within a single parameter. Public events and tasks without a declared result then take their input types from those destinations. A new producer can change the contract of another entry. Use `f.data<T>` to fix the contract or `f.discard` to keep the state empty.

### Following a send

A subscriber can send another event before the first send returns. By the time the caller starts `waitFor(send, states)`, the actor may already have passed through a requested state. Actors and parallel regions record the order in which they deliver messages. A weak map associates each returned step with its position in that record. A queued send receives its position when it runs, so it cannot claim an earlier result.

`waitFor` reads from that position and then follows new deliveries. The next microtask clears the messages and disconnects the record from the actor. During a long synchronous loop, the actor also starts a fresh record on the next top-level send after `maxSteps` deliveries. Existing waits continue. A new wait on an expired record throws because the actor can no longer tell which send reached a state.

### Data propagation and schema boundaries

The guides cover [trusted data](api.md#choose-what-enters-state) and [schemas](persistence.md#validate-state-fields).

- Data is stored by reference and never copied, frozen or made `Readonly` in types, because each would break class instances. Mutating it in place is possible in JavaScript and skips subscribers and restart keys, so return new data from a mapper. Declare fields `readonly` to have TypeScript enforce that.
- `to`, `stay` and `emit` enforce per-arm excess-property checks at compile time, including on non-fresh variables. The check covers plain records: a type with methods, such as `ReadonlyMap` or a class, accepts any subtype.
- Data that no mapper touches follows the same rule: sends, `next`, `step`, `attempt`, `can`, starting data and the results of tasks whose `done` is a bare name. A parameter infers the type of its argument and then checks it against the declared type, so completions and object literals behave as they would for a plain parameter. A schema row is exempt, because its validator decides. So is `simulate(...).job(name).resolve(value)`, which checks the value against the declared type only.
- `f.machine` rejects a state that no path from `initial` or `starts` enters. Looking for an incoming edge alone would accept two dead states that point at each other. The check is a type, so it adds no bytes to a bundle. It runs once the rest of the table is valid, takes one step per edge of the longest path, and accepts the remaining states after 900 steps, before the compiler's own limit. `history` counts every leaf of its group as reached, like `check.analyze`. A table with open names, such as ``Record<`room-${number}`, ...>``, is not checked for those names.
- An actor's `initial` and a restored snapshot can enter a state that no edge does, and the machine cannot see either. `starts` declares it. The alternative, a check in `f.actor`, would report the state far from the table and miss a snapshot.
- A mapper receives the previous data and the triggering payload. Only mapper returns can control routing with `skip`, `refuse` or `emit`. Direct successes supply data by default. Errors and bare match labels select a state unless it declares data. A schema parses the payload before commit.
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

A live send returns a step synchronously. Its non-enumerable `match`, `tasks` and `settled` properties stay out of JSON, object spreads and structured clones. TypeScript infers the task names from every possible destination. The promises resolve to outcomes, including failures and refusals.

The actor copies each new outcome before attaching the shared `match` method. This leaves domain data and shared stop signals untouched. The scheduler resolves the existing promise with that copy, so matching adds no extra microtask. Sends that share a task receive the same outcome. The actor supplies the function that builds these results to keep the matcher out of bundles that only declare tasks.

```mermaid
flowchart LR
  Input["Send / Reply"] --> Decide["Mapper + schema + work guards and keys"]
  Decide -.->|mapper or schema refuses| Refused["Keep current visit and return the reason"]
  Decide -.->|throws| AbortCommit["Keep current visit (throw or onError)"]
  Decide -.->|refused or ignored| Result["Return the result"]
  Decide -->|accepted| Publish["Detach old scopes, publish state, abort old work"]
  Publish --> Notify["waitFor -> subscribers -> onOutput -> child done"]
  Notify --> Drain["Drain queued messages"]
  Drain --> StartWork["Start work for surviving state"]
```

The actor checks work guards and restart keys once before committing a transition. The scheduler uses that selection to start work and settle sends. A matching live visit keeps its result, a new visit settles the promises of the send, a declined guard yields `skipped`, and loss of ownership yields `cancelled`. Schema issues produce a refusal before any work starts or stops. An invalid reply also reaches `onError` as `ValidationError`. An exception thrown by a mapper, validator, guard or key function during a direct send reaches the caller and preserves the current visit. Queued, worker and observer errors go to `onError`. So does a failure that a `fail` route handles: the route chooses a state and may drop the cause, and storing it in every failure state would burden machines that never show it. That report is silent without a handler, because the machine has already dealt with the failure. If `onError` itself throws, the actor finishes notifying remaining observers and starting entry work, then rethrows the reporter error in a microtask.

### Actor lifetime

`f.actor` starts its work before it returns, so nobody can forget to start it. The cost: a callback that fires during creation, such as `onOutput`, cannot use the variable the actor is about to be assigned to. Framework hooks own an unstarted session instead, because a discarded render must not start work.

### Views, groups, and child trees

- A live view (`actor.view`, `observe(actor)` and the framework adapters) bundles `state`, `data`, `send` and declared `children` into one snapshot that updates when state changes, a visit renews, or any child commits. One commit always returns the same view. In a union of states, `send` types an event that some states lack as optional, so one property serves both narrowed and shared controls. The check is the point: `send.cancel()` compiles only where the state is known to take `cancel`. A method on every view that answers `ignored` would turn that compile error into a click that does nothing. `view.is`, `view.hasChild`, and `Group.matches` narrow a single name or group and return a plain boolean for union arguments. `view.accepts` checks whether the state has a handler without running mappers.
- React starts `useMachine` on its first committed subscription, survives Strict Mode subscription replay without duplicating requests, keeps SSR and discarded renders cold, and uses `useInsertionEffect` so real unmounts stop synchronously while transient `<Activity>` hides release on a microtask if no subscriber returns.
- Both kinds of group sit under a key of the state table and compile to one flat edge representation for pure replay, verification, and simulation. They share the lifetimes of tasks, timers, watches, children and joins, the membership test at `machine.groups`, and the rule that a local handler wins. They differ in naming. `group(rows, common)` keeps names and targets as written, so grouping existing states changes no snapshot. `nest(initial, rows)(common)` prefixes names with its key and resolves targets outward, which lets two groups reuse a name and makes the group a destination with history.
- State and group names share one space, checked in types and again when the machine is created. Spreading a group's rows into the table would let a later row replace an earlier one without an error.
- The table entry carries its own compiler, so `machine` imports neither `group.js` nor `scope.js`, and `group` does not import `scope.js`. A flat group that contains a `nest` hands the whole table to the compiler of that `nest`.
- `position` and the actor use the same compiled child plans and visit slots. [The shared functions](../src/branches.ts) select children, start work in declaration order, record exits and submit one private reply when the last join member finishes. A reply runs before the next sibling starts. A slot survives a stay or a move inside its owning group, unless its key disappears or its condition becomes false. Keyed views follow the selected order and keep the snapshots of unchanged children.
- A child skips descendant selectors and work guards on an exit claimed by its parent. It commits the exit and delivers its final outputs before the parent processes the completion. A parent refusal leaves the child closed. Pure steps collect completion reasons in `refusals`, and simulations record the refused step.
- An immutable step copies only the changed path. [The live adapter](../src/mount.ts) detaches every departing session before running cleanup. Pausing captures child positions, while stopping closes them. Simulation runs the same sessions and reports startup errors on the command that triggered them.
- `persist.tree` captures active single, conditional, and keyed children plus completed join members synchronously and validates them in one versioned envelope (for both live actors and pure `position` trees). Restoring seeds the first visit and partial join results, restarts active tasks and relative delays, preserves absolute deadline timestamps, and skips re-running completed members.

### Parallel regions

[`parallel`](composition.md#run-regions-that-share-events) stores one snapshot per region as the data of an ordinary state, and an event of a region is a `stay` edge on that state. Atomic commits, pure steps, `verify`, `persist.snapshot` and `history` then follow from the flat rules, without a hook in the core. Sending one event to several child sessions would commit once per child, and an observer could see the state between two of them.

- Each public event reaches its listening regions in declaration order. A private reply belongs only to its region, even if a sibling accepts a public event with the same name. The first refusal ends the decision. If every region ignores the event, the result is `ignored`.
- One decision records every region's move on the accepted step. A nested `can` checks that same decision for a move in the selected region. A preview from an identical snapshot cannot replace a live decision.
- Before a commit, [the scheduler](../src/lifetime.ts) evaluates work guards and keys once for each region that moves and keeps running. The resulting schedule drives cancellation, task promises and startup. A throw leaves every visit intact. On first subscription, all regions select their work before any service starts.
- A root send belongs to the visit of the parent state. A region's send belongs to its own visit. A sibling's move leaves that visit and its work alone, including any pending debounce. A task reply requires its original activation.
- [The actor](../src/regions.ts) aborts all departing work across the whole tree before any region subscriber runs. It delivers each region's waits and subscriptions, then the parent's, then outputs in declaration order. A send settles against its own region after all siblings have reported their moves.
- Completion: none is implied, because a region has no `done` and a state without edges can still be left by its parent. `when` on the state writes the condition. `join` moves on by itself because its children close as they finish.
- Data: there is no shared data. A region that read a sibling could no longer be tested or reused alone. A value that two regions need travels in the event or lives in a region of its own.
- A region's machine cannot own a child, which is a compile error. A child is a session with its own queue, and a region has none. The state that runs the regions can own the child and start it from the data of a region.
- An unknown destination inside a region is reported where its `f.machine` is written, with the state and event but not the name of the region, which that call cannot know. A destination in another region is unknown in the same way. Checks across regions name both.

[The parallel benchmark](../benchmarks/parallel.mjs) measures construction and shared sends with 4, 32 and 128 regions. Each region has one local event and one shared event. Construction indexes the public listeners once. Each broadcast copies the child dictionary only on its first write after a reader, so earlier renders keep their snapshots. After building, run `node benchmarks/parallel.mjs`, or pass a second build’s `dist` directory as an argument to compare the same workload.

### Inspection

- `explain(machine)` reads the compiled table, so it cannot drift from what runs. It lives in `inspect.js`, which no bundle contains without importing it.
- `explain` replaces a step callback such as `onStep`. A callback has to be there before the bug, and it reports events only: a timer that its `when` disables, a click on an old view and a reply that came too late send none.
- Development builds follow each session in `journal.ts`, behind the same `NODE_ENV` checks as the other diagnostics. `explain` reads that memory and asks the model the rest, so it holds no second copy of the rules of a machine, apart from the forecast of which work a commit stops and starts.
- The memory keeps two segments. Each one opens with a position that `restore` accepts, taken when no timer runs if possible, so a recording that dropped its oldest steps can still run again. `explore` skips the memory, since it throws thousands of actors away.
- `record` attaches the same memory to a production actor from the outside, so the runtime carries no code for it.
- `reproduce` compares statuses, states, data and refusals after each step. [`tests/reproduce.test.ts`](../tests/reproduce.test.ts) runs six machines at random, live, and requires each recording to take the same steps in a simulation.

## Verification and simulation limits

- `analyze` checks structural reachability on declared edges without running mappers or guards.
- `verify` explores sampled transitions breadth first, deduplicating states (ignoring `Map`/`Set` insertion order) and checking `transitions` before deduplication. Passing a goal check proves an escape path exists in the sample, not that users or schedulers will take it.
- Pure `verify` and `replay` can deliver both `fail` and `done` to the same visit. `simulate` runs the actor session with pending job and watch handles plus one virtual clock across the whole child tree, enforcing single-settlement and activation-ID checks.
- `explore` searches sampled events, task outcomes, declared `watch` stream samples, child trees, and clock advances breadth first without merging equal states (identical data can hide a spent task or different remaining deadline). Only real I/O and wall-clock Promise scheduling require live actor or integration tests.

## Bundle costs

### What each import includes

`pnpm run size` bundles compiled ESM for ES2022 browsers (`esbuild` 0.28.2, production minification, gzip level 9, framework peers external) and verifies tree-shaking boundaries in both esbuild and Vite (Rolldown).

| Consumer                         | Included modules and boundaries                                                                                                                                                                                      |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `machine` (no activities)        | Compiled rows and bound `next` steps; omits scheduler, validation, groups, children, and actors.                                                                                                                     |
| `machine` + `actor` (sync)       | Adds queue, subscriptions, visit checks and the live view; omits the async scheduler.                                                                                                                                |
| `machine` with `task` or `after` | Both use the scheduler. Only `task` adds automatic promise tracking.                                                                                                                                                 |
| Trusted `data<Fields>`           | Separate from `schema`; keeps Standard Schema adapter and `ValidationError` out of trusted bundles.                                                                                                                  |
| Core and its subpaths            | `@understudy-build/fsm` never loads [`compose`](composition.md), [`activities`](activities.md) or [`workflow`](workflows.md). Each helper in a subpath tree-shakes on its own, so `batch` does not bring in `watch`. |
| `child` with `position`          | Includes child declarations, the live adapter and view helpers. A child-only tree omits the actor session and task scheduler.                                                                                        |
| `parallel`                       | Adds `parallel.js`, the region adapter `regions.js` and the view. Bundles that use only the core, `group` or `child` contain neither file, which `scripts/size.mjs` checks in esbuild and Vite.                      |
| Framework `useActor`             | Observes an existing actor without pulling in actor creation or work scheduling.                                                                                                                                     |
| React `useMachine`               | Adds committed-render callback forwarding (`follow.js`); Vue, Svelte, and Solid omit it.                                                                                                                             |
| `@understudy-build/fsm/inspect`  | The only import that brings `journal.js` into a production bundle. `verify` reads recordings without it. `scripts/size.mjs` checks both.                                                                             |
| `@understudy-build/fsm/visual`   | One bundled file with the panel, its styles and the drawing code of `figure`. It shares the other modules with the app. `fsm-visual` never enters a page. No other import loads it.                                  |
| `@understudy-build/fsm/persist`  | `snapshot`, `tree`, `persister`, `asyncPersister`, and `decode` each tree-shake independently; framework adapters never import `persist.js`.                                                                         |

### Entry points and example workloads

Each row measures a separate production bundle. The optional helper rows include both `machine` and `actor`. Brotli uses the Node default settings.

| Import or workload                                                          |  Minified |     Gzip |   Brotli |
| --------------------------------------------------------------------------- | --------: | -------: | -------: |
| `machine`                                                                   |   2,607 B |  1,330 B |  1,214 B |
| `machine`, `actor`                                                          |   6,509 B |  3,111 B |  2,843 B |
| `machine`, `actor`, `data`, `on`                                            |   6,754 B |  3,228 B |  2,944 B |
| `machine`, `actor`, `schema` (validator excluded)                           |   8,306 B |  3,811 B |  3,473 B |
| `machine`, `actor`, `task`                                                  |  10,860 B |  5,069 B |  4,640 B |
| `machine`, `actor`, `task`, `after`                                         |  12,025 B |  5,554 B |  5,069 B |
| `machine`, `actor`, `waitFor` from `@understudy-build/fsm/workflow`         |   7,941 B |  3,729 B |  3,390 B |
| `machine`, `actor`, `emit` from `@understudy-build/fsm/workflow`            |   6,758 B |  3,201 B |  2,928 B |
| `machine`, `actor`, `task`, `waitFor` from `@understudy-build/fsm/workflow` |  12,278 B |  5,659 B |  5,146 B |
| `machine`, `actor`, `watch` from `@understudy-build/fsm/activities`         |  12,890 B |  5,824 B |  5,307 B |
| `machine`, `actor`, `batch` from `@understudy-build/fsm/activities`         |  11,765 B |  5,431 B |  4,969 B |
| `benchmarks/request.ts`                                                     |  11,137 B |  5,189 B |  4,758 B |
| Lookup via `run` with an inferred result                                    |  11,031 B |  5,158 B |  4,700 B |
| Review child via `position`                                                 |  13,326 B |  5,674 B |  5,179 B |
| Review child via `actor`                                                    |  14,046 B |  6,220 B |  5,685 B |
| Review child via both APIs                                                  |  16,952 B |  7,239 B |  6,620 B |
| `machine` with `parallel` from `@understudy-build/fsm/compose`              |  12,141 B |  5,365 B |  4,906 B |
| Two regions with a timer via `actor`                                        |  18,313 B |  8,124 B |  7,437 B |
| React `useActor`                                                            |     522 B |    325 B |    284 B |
| Solid `useActor`                                                            |     527 B |    324 B |    285 B |
| Svelte `useActor`                                                           |     647 B |    367 B |    325 B |
| Vue `useActor`                                                              |     629 B |    382 B |    335 B |
| Solid `machine` + `useMachine`                                              |   6,820 B |  3,247 B |  2,970 B |
| Svelte `machine` + `useMachine`                                             |   6,856 B |  3,251 B |  2,976 B |
| Vue `machine` + `useMachine`                                                |   6,925 B |  3,296 B |  3,017 B |
| React `machine` + `useMachine`                                              |   7,486 B |  3,492 B |  3,188 B |
| `examples/auto-save.ts` (incl. Valibot)                                     |  17,221 B |  7,433 B |  6,796 B |
| `examples/payment.ts` (incl. Valibot)                                       |  17,650 B |  7,612 B |  6,962 B |
| React autosave editor (incl. Valibot)                                       |  19,064 B |  8,231 B |  7,488 B |
| React editor with child (incl. Valibot)                                     |  27,546 B | 11,487 B | 10,409 B |
| All `@understudy-build/fsm` exports                                         |  14,454 B |  6,464 B |  5,868 B |
| All `@understudy-build/fsm/compose` exports                                 |  25,368 B | 10,275 B |  9,326 B |
| All `@understudy-build/fsm/activities` exports                              |  11,445 B |  4,967 B |  4,499 B |
| All `@understudy-build/fsm/workflow` exports                                |   4,057 B |  1,916 B |  1,713 B |
| All `@understudy-build/fsm/verify` exports                                  |  24,098 B |  9,535 B |  8,669 B |
| All `@understudy-build/fsm/inspect` exports                                 |  29,276 B | 11,932 B | 10,930 B |
| All `@understudy-build/fsm/visual` exports (incl. `inspect` and `verify`)   | 111,834 B | 43,306 B | 38,794 B |
| `@understudy-build/fsm/persist` `snapshot`                                  |   5,014 B |  2,079 B |  1,879 B |
| `@understudy-build/fsm/persist` `snapshot` + `persister`                    |   6,574 B |  2,692 B |  2,451 B |
| All `@understudy-build/fsm/persist` exports                                 |  12,058 B |  4,461 B |  4,034 B |

The [review child fixture](../scripts/size.mjs) finishes one child and reads the resulting parent state. The size check limits either API alone to about 6 KiB gzip and both to about 7 KiB. It also sets an upper bound on the gzip size of each flat machine, actor, task and timer bundle.

The flat player weighs 3,660 B gzip. The nested player adds 721 B for `nest` and `history`. A flat `group` excludes `scope.js`.

### Historical measurements

The benchmark consumers use the current API, so the earlier columns are recorded results. Check out `89c0cd5` and run `pnpm run benchmark --baseline` there to rebuild the first four. Cells show minified bytes / gzip level 9 bytes (payment and auto-save include Valibot 1.6.0).

| Consumer            | `14b14d6` (original) | `c746100` (reviewed) | `e298929` (pre-schema) | `ceb6286` (shared overload) | `9e00d86` (children) |      `0bbdc27` |        Current |
| ------------------- | -------------------: | -------------------: | ---------------------: | --------------------------: | -------------------: | -------------: | -------------: |
| Toggle              |        3,400 / 1,512 |        3,205 / 1,474 |          2,801 / 1,402 |               2,848 / 1,432 |        2,925 / 1,472 |  2,976 / 1,524 |  2,706 / 1,381 |
| Toggle with actor   |        9,606 / 4,129 |        6,921 / 3,101 |          5,979 / 2,829 |               6,026 / 2,863 |        6,444 / 3,020 |  5,530 / 2,698 |  6,621 / 3,167 |
| Cancellable request |       11,526 / 4,850 |        8,231 / 3,626 |          7,203 / 3,330 |               7,963 / 3,627 |        7,765 / 3,556 |  9,597 / 4,430 | 11,137 / 5,189 |
| Payment (Valibot)   |       12,432 / 5,148 |        9,871 / 4,233 |          9,241 / 4,100 |              12,397 / 5,208 |       12,988 / 5,453 | 15,677 / 6,626 | 17,650 / 7,612 |
| Auto-save (Valibot) |       12,307 / 5,104 |        9,698 / 4,168 |          8,710 / 3,903 |              12,086 / 5,093 |       12,677 / 5,329 | 15,374 / 6,508 | 17,221 / 7,433 |

The synchronous actor excludes the scheduler. Keyed watches use `family.js`, while keyed children share the selection and completion logic in `branches.js` with ordinary children and joins.

### Authoring cost

`node scripts/authoring.mjs --baseline` counts non-whitespace characters across the complete `payment` and `auto-save` modules (imports, services, and outputs included). Inferred tables (`examples/`) take 2,347 combined characters and 7,886 gzip bytes. Explicit contract tables (`benchmarks/table-*`) take 2,422 characters and 6,290 gzip bytes.

| Field declaration style           | Payment | Auto-save | Combined |
| --------------------------------- | ------: | --------: | -------: |
| Descriptors `14b14d6`             |   1,262 |       824 |    2,086 |
| Projectors `c746100`              |   1,249 |       930 |    2,179 |
| String helper `e298929`           |   1,153 |       849 |    2,002 |
| Shared `state` overload `ceb6286` |   1,189 |       950 |    2,139 |
| Automatic task promises `89c0cd5` |   1,293 |       949 |    2,242 |
| Separate state data `c1495de`     |   1,276 |       995 |    2,271 |
| Inferred data (current)           |   1,337 |     1,010 |    2,347 |

### Type checking cost

[`benchmarks/types.ts`](../benchmarks/types.ts) declares a search machine, starts an actor and matches its view. `pnpm run consumer` counts its type instantiations against the packed declarations with `skipLibCheck`, and fails when a compiler exceeds its budget. TypeScript 7 counts with `--singleThreaded`, since parallel checkers repeat work.

| Compiler       | `f25379a` | Current | Budget |
| -------------- | --------: | ------: | -----: |
| TypeScript 5.9 |    57,076 |  15,318 | 15,600 |
| TypeScript 6.0 |    57,557 |  15,397 | 15,700 |
| TypeScript 7.1 |    65,679 |  15,422 | 15,750 |

TypeScript compares every member of a generic type twice per parameter to learn how it varies. For `Machine`, that expanded the `next` cursor for machines no app declares. `Machine`, `Next`, `Actor` and `Actions` now carry variance modifiers and leave one cheap parameter measured. That parameter keeps the comparison inconclusive, so assigning a machine or actor to a wider type still compares members. `observe` and the `useActor` hooks infer from the type of `actor.view` alone, which spares the compiler from taking the whole actor type apart to rebuild the same view.

Run `pnpm run consumer` after changing public types. It measures the packed declarations and compiles the declarations emitted by a second package.

`f.task` and the other calls that take settings infer the type of what you wrote, then check it against what the call accepts (`Settings` in `src/activity.ts`). Checking it as the constraint of the type parameter would lose it: after one misspelled setting, TypeScript infers the constraint instead, and `done` and `fail` get blamed for a mistake in `input`.

[A machine inside a generic function](api.md#reuse-a-machine-for-any-type) stores a type parameter `T` that TypeScript cannot take apart yet. It holds back the answer to a conditional type such as `[T] extends [void]`, and every type built on that answer stays unsettled: the machine's own states and events, then the parameter of `f.actor`, which matched nothing. The types in `src/model.ts` therefore never ask that question about user data directly:

- `Fits` asks through inference. TypeScript replaces an inferred candidate that misses its constraint with the constraint, so there is always an answer, and it uses what `T` extends.
- `IsNever`, `IsVoid`, `IsKnown` and `Holds` ask in a form that TypeScript settles as a no for an open `T`, at half the cost.
- Both carry the name of the state, event or edge that asks. TypeScript would otherwise settle the question once, for the library's own type parameters.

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
