# Design and bundle costs

This document records why the library works the way it does and what it costs. To use it, start with the [guides](README.md).

A **visit** is one stay in a state, from the moment it is entered until it is left or entered again. The machine decides whether an event can change state. The actor decides whether the caller or worker belongs to the current visit. They are separate because the state alone cannot tell: a second search for the same city produces the same state and data as the first, yet the first response must never overwrite the second.

| Question                         | Governing mechanism                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Which data and events are legal? | Active state and its schema. A [quote](../examples/quote.ts) cannot check out before pricing.                                              |
| Is a captured send still valid?  | Visit identity. Re-entering the same state starts a new visit and makes earlier sends stale.                                               |
| Should async work restart?       | Owner scope and restart key. Changing teams replaces permissions while keeping profile alive.                                              |
| Does work survive unmount?       | The owner. An actor runs until `stop()`. A framework hook stops on unmount. `run: "observed"` and `onUnsubscribe` cover the cases between. |

## What the core exports

Use `import * as f from "@understudy-build/fsm"` for all core operations. Each operation still has its own implementation. For example, `src/watch.ts` defines `f.watch` and its channel types. The scheduler and compiler symbols stay private.

Only the [framework adapters](frameworks.md) and [visual editor](visual.md) have separate entry points.

| Area                                                | Root exports                                                                                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Machine and actor                                   | `machine`, `actor`, `data`, `returns`, `discard`, `on`, `schema`, `to`, `stay`, `refuse`, `skip`, `run`, `task`, `after`, `start`, `select` |
| [Activities](activities.md)                         | `call`, `watch`, `batch`, `acquire`, `deadline`, `debounce`                                                                                 |
| [Resources](activities.md#borrow-what-the-app-owns) | `resource`, `slot`, `call`, `run`, `watch`                                                                                                  |
| [Workflow](workflows.md)                            | `when`, `waitFor`, `emit`, `match`                                                                                                          |
| [Composition](composition.md)                       | `group`, `nest`, `history`, `child`, `join`, `parallel`, `position`, `observe`                                                              |
| [Persistence](persistence.md)                       | `decode`, `snapshot`, `tree`, `persister`, `asyncPersister`                                                                                 |
| [Verification](testing.md)                          | `analyze`, `replay`, `verify`, `mermaid`, `interleave`, `virtualClock`, `simulate`, `explore`, `reproduce`                                  |
| [Inspection](inspection.md)                         | `explain`, `record`                                                                                                                         |

The root also exports four errors as `f.ValidationError`, `f.FeedbackLoop`, `f.ReleaseFailed` and `f.Stopped`.

## Transition model

### Unified table syntax

Flat, nested and explicit-contract machines compile from one row format. A row entry that holds a private declaration symbol is an activity. Anything else is an event, so an event can be called `task`, `after` or `done`.

Tasks, timers, watches and children reserve private reply names (`<name>.done`, `<name>.each`, `<name>.fail`, `<name>.after`, or `<child>.done.<state>`) so pure replay and simulation share one graph. Actors reject these names from outside. Renaming an activity changes its reply names in recorded traces.

### One shape per concept

| Concept                               | Shape                                                                                                      |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| State                                 | `{ state, data }`, plus `history` when a machine uses `history`                                            |
| Event, in a step, a trace or a sample | `{ type, data }`, or the bare name when there is no data                                                   |
| Step                                  | The new state with `status`, `kind`, `outputs` and optional `starts`, or `{ status, reason }` when refused |
| Task result                           | `{ status, value }`, `{ status, error }` or `{ status }`                                                   |
| Codec or storage result               | `{ status, value }` or a failure `status` with its details                                                 |

The name and the data never share an object, so a state's data can be a string, a list or a class instance, and no field name is reserved. The library never looks inside your data to decide what it is (the data of a state with regions is its own record of their snapshots): `f.refuse`, `f.skip`, `f.start` and `emit` return values carrying a private symbol. A task result that no mapper touched is stored as data even if the service returned one of those values.

`match(decide, cases)` evaluates the decision once per step, including for a private task reply. It routes by the result's `kind` and exposes every route to the inspector.

`match(value, cases)` handles a value immediately by its `kind`. Use `f.match(value, { by, match })` for another field. A task's own `match` still requires `by` for tagged objects.

### Declare data once

`f.data<T>` is a TypeScript instantiation expression. Each use shares one runtime value. Its type carries `T` to the row or task that consumes it. A terminal row needs only the declaration. `f.on(declaration, events)` adds handlers while TypeScript infers their names and parameter types. A tuple also makes a short row, but loses the source type inside nested mappers.

`f.run(fn, options)` binds a default task by name. The actor resolves it when opening a session. `f.task(options)` leaves that binding to the caller. Required services are checked throughout a tree, including children that have yet to start. A simulation supplies its own outcomes and never invokes the default.

The compiler resolves names inside groups before it infers data. Each plain destination combines the values that can reach it from mapped transitions, typed tasks, watches, child exits and joins. When no incoming value supplies the data, the state must satisfy the parameters of all its `f.run` services. A named input contributes one required field. The compiler takes the intersection across services and preserves any union within a single parameter. Public events and tasks without a declared result then take their input types from those destinations. A new producer can change the contract of another entry. Use `f.data<T>` to fix the contract or `f.discard` to keep the state empty.

### Following a send

A subscriber can send another event before the first send returns. By the time the caller starts `waitFor(step, states)`, the actor may already have passed through a requested state. Actors and parallel regions record the order in which they deliver messages. A hidden property of each returned step holds its position in that record. A queued send receives its position when it runs, so it cannot claim an earlier result.

`waitFor` reads from that position and then follows new deliveries. The next microtask clears the messages and disconnects the record from the actor. During a long synchronous loop, the actor also starts a fresh record on the next top-level send after `maxSteps` deliveries. Existing waits continue. A new wait on an expired record throws because the actor can no longer tell which send reached a state.

### Data propagation and schema boundaries

The guides cover [trusted data](api.md#choose-what-enters-state) and [schemas](persistence.md#validate-state-fields).

- Data is stored by reference and never copied, frozen or made `Readonly` in types, because each would break class instances. Mutating it in place is possible in JavaScript and skips subscribers and restart keys, so return new data from a mapper. Declare fields `readonly` to have TypeScript enforce that.
- `to`, `stay` and `emit` enforce per-arm excess-property checks at compile time, including on non-fresh variables. The check covers plain records: a type with methods, such as `ReadonlyMap` or a class, accepts any subtype.
- Data that no mapper touches follows the same rule: sends, `next`, `step`, `attempt`, `can`, starting data and the results of tasks whose `done` is a bare name. A parameter infers the type of its argument and then checks it against the declared type, so completions and object literals behave as they would for a plain parameter. A schema row is exempt, because its validator decides. So is `simulate(...).job(name).resolve(value)`, which checks the value against the declared type only.
- `f.machine` rejects a state that no path from `initial` or `starts` enters. Looking for an incoming edge alone would accept two dead states that point at each other. The check is a type, so it adds no bytes to a bundle. It runs once the rest of the table is valid, takes one step per edge of the longest path, and accepts the remaining states after 900 steps, before the compiler's own limit. `history` counts every leaf of its group as reached, like `f.analyze`. A table with open names, such as ``Record<`room-${number}`, ...>``, is not checked for those names.
- An actor's `initial` and a restored snapshot can enter a state that no edge does, and the machine cannot see either. `starts` declares it. The alternative, a check in `f.actor`, would report the state far from the table and miss a snapshot.
- A mapper receives the previous data and the triggering payload. Only mapper returns can control routing with `skip`, `refuse` or `emit`. Direct successes supply data by default. Errors and bare match labels select a state unless it declares data. A schema parses the payload before commit.
- Mappers receive data only. A handler shared by a group cannot see which leaf it runs in: give the leaves their own handlers when the answer differs.
- On `stay`, if a validator clones plain data identically (same prototype, own keys, descriptors, and values), the runtime reuses the prior reference, for the whole value or field by field, so keyed tasks do not restart without cause.

### Automatic transitions and activity lifetimes

The accepted step carries the path of its `when` rules under a private symbol, so `verify` records the intermediate edges and the scheduler notices a group that was left and re-entered in one step.

- One selection decides what a committed state runs, for tasks, timers, watches and children alike. It compares the declarations of the state with what runs, by key. A run or child that stays keeps the same object, so that object is also the proof that a late reply still counts.
- `after`, `deadline` and `debounce` share one timer scheduler.
- `batch` runs under one `AbortController` instead of `AbortSignal.any`, which older browsers lack.
- `f.resource` declares a dependency. A supply publishes the current value and tells borrowers when it changes. The scheduler checks that publication again before it accepts a reply. A supply may use `settle` to delay delivery until the provider is ready.
- A step describes its calls in `starts`. A later automatic entry cancels calls from the visit it leaves. Calls sharing a name and key replace each other before delivery. A resource call can check `when` against the latest committed data.
- `acquire` releases on a separate `AbortSignal`, because the visit that acquired the receipt has already been aborted.
- `task`, `acquire` and a replying `watch` [need `input` or `key`](work.md#declare-input-or-key-when-the-data-can-change) when another edge can change their data. The type check runs only for activities that omit both, which keeps it cheap for the others.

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
- Each table entry carries its compiler. A flat `machine` omits both `group.js` and `nest.js`. A `group` shares row rules with `nest` through `scope.js`. A flat group that contains a `nest` hands the whole table to the compiler of that `nest`.
- `position` and the actor use the same compiled child plans and visit slots, but separate adapters: a pure step can fork its tree, while a live one must stop and start sessions in delivery order. [The shared functions](https://github.com/understudy-build/fsm/blob/main/src/branches.ts) select children, start work in declaration order, record exits and submit one private reply when the last join member finishes. A reply runs before the next sibling starts. A slot survives a stay or a move inside its owning group, unless its key disappears or its condition becomes false. Keyed views follow the selected order and keep the snapshots of unchanged children.
- A child skips descendant selectors and work guards on an exit claimed by its parent. It commits the exit and delivers its final outputs before the parent processes the completion. A parent refusal leaves the child closed. Pure steps collect completion reasons in `refusals`, and simulations record the refused step.
- An immutable step copies only the changed path. [The live adapter](https://github.com/understudy-build/fsm/blob/main/src/mount.ts) detaches every departing session before running cleanup. Pausing keeps every child session and suspends its work, so a `finish` task can still reach the visit that started it. Stopping closes them. A child reads whether to run from its parent, because its own subscribers must not keep it running alone. Simulation runs the same sessions and reports startup errors on the command that triggered them.
- `f.tree` captures active single, conditional, and keyed children plus completed join members synchronously and validates them in one versioned envelope (for both live actors and pure `position` trees). Restoring seeds the first visit and partial join results and skips completed members.
- `f.tree` also saves one record per task and timer of each node: the ID of a run, the time at which a timer fires, or the fact that it replied. The time is absolute, because a save taken at the commit stays right for as long as the visit lasts, and nothing has to run when a process dies. A saved delay would need a write per tick. A record never holds a result or a receipt. The scheduler creates an ID only when a service or a save reads it.
- Loading drops a record that the machine cannot use in the saved state, such as that of a renamed timer, so a release keeps what people saved. A malformed record makes the whole save `invalid`.

### Parallel regions

[`parallel`](composition.md#run-regions-that-share-events) stores one snapshot per region as the data of an ordinary state, and an event of a region is a `stay` edge on that state. Atomic commits, pure steps, `verify`, `f.snapshot` and `history` then follow from the flat rules, without a hook in the core. Sending one event to several child sessions would commit once per child, and an observer could see the state between two of them.

- Each public event reaches its listening regions in declaration order. A private reply belongs only to its region, even if a sibling accepts a public event with the same name. The first refusal ends the decision. If every region ignores the event, the result is `ignored`.
- One decision records every region's move on the accepted step. A nested `can` checks that same decision for a move in the selected region. A preview from an identical snapshot cannot replace a live decision.
- Before a commit, every region evaluates its work. [The scheduler](https://github.com/understudy-build/fsm/blob/main/src/lifetime.ts) evaluates guards and keys once for each region that moves and keeps running, and returns the commit that stops and reserves work. A throw leaves every visit intact, because no commit has run yet. On first subscription, all regions select their work before any service starts.
- A root send belongs to the visit of the parent state. A region's send belongs to its own visit. A sibling's move leaves that visit and its work alone, including any pending debounce. A task reply requires its original activation.
- [The actor](https://github.com/understudy-build/fsm/blob/main/src/regions.ts) aborts all departing work across the whole tree before any region subscriber runs. It delivers each region's waits and subscriptions, then the parent's, then outputs in declaration order. A send settles against its own region after all siblings have reported their moves.
- Completion: none is implied, because a region has no `done` and a state without edges can still be left by its parent. `when` on the state writes the condition. `join` moves on by itself because its children close as they finish.
- Data: there is no shared data. A region that read a sibling could no longer be tested or reused alone. A value that two regions need travels in the event or lives in a region of its own.
- A region's machine cannot own a child, which is a compile error. A child is a session with its own queue, and a region has none. The state that runs the regions can own the child and start it from the data of a region.
- An unknown destination inside a region is reported where its `f.machine` is written, with the state and event but not the name of the region, which that call cannot know. A destination in another region is unknown in the same way. Checks across regions name both.

[The parallel benchmark](https://github.com/understudy-build/fsm/blob/main/benchmarks/parallel.mjs) measures construction and shared sends with 4, 32 and 128 regions. Each region has one local event and one shared event. Construction indexes the public listeners once. Each broadcast copies the child dictionary only on its first write after a reader, so earlier renders keep their snapshots. After building, run `node benchmarks/parallel.mjs`, or pass a second build’s `dist` directory as an argument to compare the same workload.

### Inspection

- `explain(machine)` reads the compiled table, so it cannot drift from what runs. It lives in `explain.js`.
- `explain` replaces a step callback such as `onStep`. A callback has to be there before the bug, and it reports events only: a timer that its `when` disables, a click on an old view and a reply that came too late send none.
- Development builds follow each session in `journal.ts`, behind the same `NODE_ENV` checks as the other diagnostics. `explain` reads that memory and asks the model the rest. Its forecast of the work that a commit stops and starts calls the functions of the scheduler (`schedule.ts`, `branches.ts`), so it holds no second copy of the rules of a machine.
- The memory keeps two segments. Each one opens with a position that `restore` accepts, which includes what each timer has left, so a recording that dropped its oldest steps can still run again. `explore` skips the memory, since it throws thousands of actors away.
- `record` attaches the same memory to a production actor from the outside, so the runtime carries only the hooks that it listens to.
- `reproduce` compares statuses, states, data and refusals after each step. [`tests/reproduce.test.ts`](https://github.com/understudy-build/fsm/blob/main/tests/reproduce.test.ts) runs randomized live sessions across representative machines and requires each recording to take the same steps in a simulation.

## Verification and simulation limits

- `analyze` checks structural reachability on declared edges without running mappers or guards.
- `verify` explores sampled transitions breadth first, deduplicating states (ignoring `Map`/`Set` insertion order) and checking `transitions` before deduplication. Passing a goal check proves an escape path exists in the sample, not that users or schedulers will take it.
- Pure `verify` and `replay` can deliver both `fail` and `done` to the same visit. `simulate` runs the actor session with pending job and watch handles plus one virtual clock across the whole child tree, enforcing single-settlement and activation-ID checks.
- `explore` searches sampled events, task outcomes, declared `watch` stream samples, child trees, and clock advances breadth first. It goes on from each situation once: the state tree, running work with the time that each timer has left, timer order, unanswered operations, and answers that a batch or resource still holds. Two histories with the same situation answer every later command alike, provided that mappers and guards are pure. A restart key can be an object, which counts as the same key only when it is the same object. Once the search meets such a key, it also tells apart the objects that outlive one simulation, and looks again at every situation that it skipped before. It does not notice a guard or mapper that compares an object with a constant by `===`. [`tests/explore.test.ts`](https://github.com/understudy-build/fsm/blob/main/tests/explore.test.ts) compares the search with one that merges nothing. An invariant that reads `steps`, `outputs` or an operation `id` depends on the history, so the search notices the read and stops merging. Reading `now` or `next` keeps equal situations at different times apart. Data without a structural key, such as a class instance, is never merged. Only real I/O and wall-clock Promise scheduling require live actor or integration tests.

## Bundle costs

`pnpm run bench:size` bundles compiled ESM for ES2022 browsers (esbuild, production minification, gzip level 9, framework peers external) and verifies tree-shaking boundaries in both esbuild and Vite (Rolldown).

### Entry points and example workloads

Each row measures a separate production bundle. The flat authoring row retains the machine and actor operations in the first row [above](#what-the-core-exports) and their error classes. The full root row retains every export, including verification and inspection. Rows labeled “helpers together” retain the root exports for that area listed [above](#what-the-core-exports), including its error classes. Brotli uses the Node default settings. The command fails when this table is out of date, and `pnpm run bench:size --write` updates it.

| Import or workload                                                        |  Minified |     Gzip |   Brotli |
| ------------------------------------------------------------------------- | --------: | -------: | -------: |
| `machine`                                                                 |   2,667 B |  1,348 B |  1,220 B |
| `machine`, `actor`                                                        |   7,641 B |  3,562 B |  3,230 B |
| `machine`, `actor`, `data`, `on`                                          |   7,890 B |  3,679 B |  3,336 B |
| `machine`, `actor`, `schema` (validator excluded)                         |   9,441 B |  4,289 B |  3,888 B |
| Call on a borrowed connection                                             |  17,900 B |  7,960 B |  7,281 B |
| Run on a borrowed connection                                              |  17,702 B |  7,927 B |  7,276 B |
| Watch on a borrowed connection                                            |  18,471 B |  8,230 B |  7,549 B |
| Resource helpers together                                                 |  15,149 B |  6,665 B |  6,105 B |
| `machine`, `actor`, `call`                                                |  13,132 B |  6,061 B |  5,536 B |
| `machine`, `actor`, `task`                                                |  13,324 B |  6,127 B |  5,567 B |
| `machine`, `actor`, `task`, `after`                                       |  15,048 B |  6,870 B |  6,268 B |
| `machine`, `actor`, `waitFor`                                             |   9,146 B |  4,219 B |  3,810 B |
| `machine`, `actor`, `emit`                                                |   7,893 B |  3,656 B |  3,319 B |
| `machine`, `actor`, `task`, `waitFor`                                     |  14,824 B |  6,757 B |  6,163 B |
| `machine`, `actor`, `watch`                                               |  14,174 B |  6,470 B |  5,916 B |
| `machine`, `actor`, `batch`                                               |  13,912 B |  6,378 B |  5,795 B |
| Toggle                                                                    |   2,766 B |  1,394 B |  1,287 B |
| Toggle with actor                                                         |   7,749 B |  3,623 B |  3,296 B |
| `benchmarks/request.ts`                                                   |  13,603 B |  6,249 B |  5,692 B |
| Lookup via `run` with an inferred result                                  |  13,563 B |  6,255 B |  5,715 B |
| Flat player with `group`                                                  |   9,343 B |  4,380 B |  3,990 B |
| Nested player with `nest`                                                 |  11,085 B |  5,101 B |  4,654 B |
| Review child via `position`                                               |  15,609 B |  6,677 B |  6,115 B |
| Review child via `actor`                                                  |  15,907 B |  6,998 B |  6,401 B |
| Review child via both APIs                                                |  20,214 B |  8,596 B |  7,841 B |
| `machine` with `parallel`                                                 |  13,535 B |  5,991 B |  5,464 B |
| Two regions with a timer via `actor`                                      |  21,871 B |  9,686 B |  8,830 B |
| React `useActor`                                                          |     522 B |    326 B |    284 B |
| Solid `useActor`                                                          |     527 B |    328 B |    280 B |
| Svelte `useActor`                                                         |     686 B |    390 B |    343 B |
| Vue `useActor`                                                            |     659 B |    400 B |    346 B |
| Solid `machine` + `useMachine`                                            |   7,882 B |  3,668 B |  3,353 B |
| Svelte `machine` + `useMachine`                                           |   7,948 B |  3,690 B |  3,371 B |
| Vue `machine` + `useMachine`                                              |   8,019 B |  3,732 B |  3,398 B |
| React `machine` + `useMachine`                                            |   8,899 B |  4,087 B |  3,711 B |
| `examples/auto-save.ts` (incl. Valibot)                                   |  20,315 B |  8,793 B |  8,026 B |
| `examples/payment.ts` (incl. Valibot)                                     |  21,116 B |  9,134 B |  8,323 B |
| React autosave editor (incl. Valibot)                                     |  22,488 B |  9,704 B |  8,808 B |
| React editor with child (incl. Valibot)                                   |  31,089 B | 12,969 B | 11,810 B |
| Flat machine authoring and actor APIs                                     |  17,913 B |  7,968 B |  7,264 B |
| All `@understudy-build/fsm` exports                                       | 124,774 B | 48,101 B | 43,044 B |
| Composition helpers together                                              |  28,461 B | 11,627 B | 10,580 B |
| Activity helpers together                                                 |  14,022 B |  6,186 B |  5,610 B |
| Workflow helpers together                                                 |   4,563 B |  2,134 B |  1,928 B |
| Verification helpers together                                             |  32,132 B | 12,853 B | 11,765 B |
| Inspection helpers together                                               |  33,571 B | 13,714 B | 12,546 B |
| All `@understudy-build/fsm/visual` exports (incl. `inspect` and `verify`) | 125,215 B | 48,797 B | 43,590 B |
| `snapshot`                                                                |   5,014 B |  2,084 B |  1,894 B |
| `snapshot` + `persister`                                                  |   7,715 B |  3,163 B |  2,866 B |
| Persistence helpers together                                              |  15,523 B |  5,787 B |  5,277 B |

The [review child fixture](https://github.com/understudy-build/fsm/blob/main/benchmarks/size.mjs) finishes one child and reads the resulting parent state. `benchmarks/size.mjs` enforces gzip budgets for each entry point, child API combination, and consumer workload.

The nested player declares the same machine as the flat one, so the difference is the cost of `nest`. A flat `group` excludes `nest.js`.

### What each import includes

| Consumer                         | Included modules and boundaries                                                                                                                                                                                       |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `machine` (no activities)        | Compiled rows and bound `next` steps; omits scheduler, validation, groups, children, and actors.                                                                                                                      |
| `machine` + `actor` (sync)       | Adds queue, subscriptions, visit checks and the live view; omits the async scheduler.                                                                                                                                 |
| `machine` with `task` or `after` | Both use the scheduler. Only `task` adds automatic promise tracking. Both omit the borrowing runtime and slots.                                                                                                       |
| `call`, `run` or `watch`         | Each operation brings its own runner. Passing a resource adds the borrowing runtime through `resource`. A call on a socket can omit the request and stream runners.                                                   |
| Trusted `data<Fields>`           | Separate from `schema`; keeps Standard Schema adapter and `ValidationError` out of trusted bundles.                                                                                                                   |
| Core imports                     | Bundlers can drop unused exports for both `f.machine` and `import { machine }`. Passing the entire namespace to another function can retain every export. Native ESM without a bundler evaluates the full core graph. |
| `child` with `position`          | Includes child declarations, the live adapter and view helpers. A child-only tree omits the actor session and task scheduler.                                                                                         |
| `parallel`                       | Adds `parallel.js`, the region adapter `regions.js` and the view. Bundles that use only the core, `group` or `child` contain neither file, which `benchmarks/size.mjs` checks in esbuild and Vite.                    |
| Framework `useActor`             | Observes an existing actor without pulling in actor creation or work scheduling.                                                                                                                                      |
| React `useMachine`               | Adds committed-render callback forwarding (`follow.js`); Vue, Svelte, and Solid omit it.                                                                                                                              |
| `explain` and `record`           | Brings `journal.js` into production bundles, as does `visual`. `verify` reads recordings without the journal. `benchmarks/size.mjs` checks these boundaries.                                                          |
| `@understudy-build/fsm/visual`   | One bundled file with the panel, its styles and the drawing code of `figure`. It shares the other modules with the app. `fsm-visual` never enters a page. No other import loads it.                                   |
| Persistence                      | `snapshot`, `tree`, `persister`, `asyncPersister`, and `decode` each tree-shake independently; framework adapters never import `persist.js`.                                                                          |

### Authoring cost

`node benchmarks/authoring.mjs` compares non-whitespace characters and combined gzip size between inferred tables (`examples/payment.ts`, `examples/auto-save.ts`, with Valibot validation and package imports) and explicit contract tables (`benchmarks/table-payment.ts`, `benchmarks/table-auto-save.ts`, with relative imports and trusted input).

### Type checking cost

[`benchmarks/types.ts`](https://github.com/understudy-build/fsm/blob/main/benchmarks/types.ts) declares a search machine, starts an actor and matches its view. `pnpm run bench:types` counts its type instantiations against the built declarations with `skipLibCheck`, and fails when a compiler exceeds its budget or this table is out of date. TypeScript 7 counts with `--singleThreaded`, since parallel checkers repeat work.

| Compiler       | Current | Budget |
| -------------- | ------: | -----: |
| TypeScript 5.9 |  17,230 | 17,400 |
| TypeScript 6.0 |  17,312 | 17,500 |
| TypeScript 7.1 |  17,350 | 17,550 |

TypeScript compares every member of a generic type twice per parameter to learn how it varies. Without variance modifiers, checking `Machine` expands the `next` cursor for machines no app declares. `Machine`, `Next`, `Actor`, `Actions` and the cases of a view carry variance modifiers and leave one cheap parameter measured. That parameter keeps the comparison inconclusive, so assigning a machine or actor to a wider type still compares members. TypeScript measures at the first generic call that infers from the type, so mapping a list of keyed children is what pays for an expensive parameter. An actor therefore measures its output, which its view never mentions, and a view measures its children, which its sends never mention. `observe` and the `useActor` hooks infer from the type of `actor.view` alone, which spares the compiler from taking the whole actor type apart to rebuild the same view.

After changing public types, run `pnpm run bench:types` to measure them and `pnpm run test:package` to compile the declarations that a second package emits.

`f.task` and the other calls that take settings infer the type of what you wrote, then check it against what the call accepts (`Settings` in `src/request.ts`). Checking it as the constraint of the type parameter would lose it: after one misspelled setting, TypeScript infers the constraint instead, and `done` and `fail` get blamed for a mistake in `input`.

TypeScript types the arguments of a call in two passes, and `f.machine` uses both to type a mapper from the table around it:

- TypeScript leaves a nested call for the second pass when one of its overloads is generic and returns a function. `f.to`, `f.stay`, `f.after`, `when`, `debounce` and `deadline` have such an overload (`Late` in `src/edge.ts`), which nothing can call. The first pass then types every service.
- An unfinished cell stops TypeScript from inferring the type parameter of the whole table, but a mapped type still infers the finished cells. `Draft` in `src/hierarchy.ts` collects them, and `Hints` works out from them what each undeclared state receives.
- `f.run`, `f.task` and `batch` settle in the first pass, so in an undeclared state they cannot read what other work supplies. Starting data is known by then, and `Hints` offers it to them.

[A machine inside a generic function](reference/types.md#reuse-a-machine-for-any-type) stores a type parameter `T` that TypeScript cannot take apart yet. It holds back the answer to a conditional type such as `[T] extends [void]`, and every type built on that answer stays unsettled: the machine's own states and events, then the parameter of `f.actor`, which matched nothing. The types in `src/model.ts` therefore never ask that question about user data directly:

- `Fits` asks through inference. TypeScript replaces an inferred candidate that misses its constraint with the constraint, so there is always an answer, and it uses what `T` extends.
- `IsNever`, `IsVoid`, `IsKnown` and `Holds` ask in a form that TypeScript settles as a no for an open `T`, at half the cost.
- Both carry the name of the state, event or edge that asks. TypeScript would otherwise settle the question once, for the library's own type parameters.

Groups travel in a type parameter of `Machine` rather than a subtype, so the compiler does not infer an actor through every member of a chart subtype. The checks on a table are mapped over its keys, so a table without groups never evaluates the checks for groups.
