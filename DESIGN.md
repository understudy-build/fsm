# How the machine and actor share a transition table

The machine decides whether an event can change state. The actor decides whether the callback that sent it still owns the right to act. A second search for the same city has the same state tag and fields as the first, but the first response must never replace the second.

| Question                            | What determines the answer                                                                        |
| ----------------------------------- | ------------------------------------------------------------------------------------------------- |
| Which fields and actions are legal? | The active state. A [quote](examples/quote.ts) must have a price before checkout.                 |
| Is a captured action still valid?   | The visit. Even a transition back to the same tag starts a new visit.                             |
| Should a request restart?           | Its owner and restart key. A team change can replace permissions while the profile keeps loading. |
| Can work continue after unmount?    | Subscriptions, `start()` and the task’s `onUnsubscribe` policy.                                   |

See the [quickstart](README.md#install-and-run) for runnable examples, [bundle costs](#what-each-import-includes) for import boundaries and [design comparisons](#design-comparisons) for the original experiments.

## Transition rules

### One table from a toggle to a payment

Use `machine(initial, rows)`. A string names a destination, `to` maps its fields and `stay` keeps the visit. A row key names an event unless its value is a `task`, `after`, `deadline`, `debounce`, `batch`, `resource`, `when`, `child`, or `join` declaration. The same row syntax works in `machine<Contract>()({ initial, states, internal })` when an existing application owns the unions. The object form also lets inferred machines mark worker events private.

The compiler recognizes declarations by a private symbol, so an ordinary transition can carry metadata named `expand`. Inferred and explicit tables share checks for declaration ownership and destinations. An invalid target or payload can identify the row and event in a TypeScript diagnostic.

In [payment](examples/payment.ts), `pay` is a public event in `idle` and a service in `paying`. Each task needs a binding. The compiler reserves its private outcome tags and checks every branch of a finite result. A recorded `pay.done` carrying `"challenged"` selects only `confirming`.

### Selecting fields

`state<Fields>()` supplies the source type for a direct row. A bare public destination infers a payload from those fields. A single bare task success infers the service result the same way. The row builder leaves a marker at runtime. TypeScript erases the field names, so both forms copy every own enumerable field and set the destination tag last. Plain rows discard the payload. Failures, timers, child results and finite result cases still need explicit mappings or projectors for required fields. The table also checks that the actual source provides every field read by an extracted task or timer selector.

Use a projector to select trusted fields and a synchronous [Standard Schema v1](https://standardschema.dev/schema) validator for untrusted input. The [adapter](src/schema.ts) shares this protocol with [persistence](src/persist.ts). The application chooses the validator.

A bare public transition parses the event fields without `_tag`. For a bare schema destination, a task or timer supplies the latest source fields, a child supplies its final fields and a join supplies member results. A mapper supplies the input explicitly. The machine parses once per accepted decision, before publishing a state or delivering outputs. Initial states and restored snapshots already contain the output.

Object spread skips non-enumerable fields, so the adapter rejects them at the top level and identifies the offending string or symbol key. A `stay` can retain a nested reference when a validator clones plain data. The mapper must supply the original reference, and the clone must preserve the prototype, own keys, property descriptors and values. Reusing an unequal value could hide a schema transform and prevent a keyed request from restarting.

A schema issue throws `ValidationError` with the original paths. A queued send or private reply reports the error through `onError`. A refusal carries a typed business reason and bypasses the destination parser. The [schema tests](tests/schema.test.ts) exercise both paths and replay invalid input through the simulator.

A transition must finish synchronously. The adapter can only detect a promise after calling the validator, when side effects may already have started. It observes the returned rejection and throws `TypeError`. Run asynchronous checks with `decode` before dispatch.

[Payment](examples/payment.ts) uses `schema(v.object({ invoice: v.string() }))` for every state that carries an invoice. In [autosave](examples/auto-save.ts), TypeScript checks the `saving` row before inferring its siblings. The `stay` mapper therefore uses `v.InferInput<typeof fields>` for the edit event. The saving schema checks both the current draft and the optional queued draft, including empty strings.

### Automatic transitions and work

The first accepted `when` rule wins. Evaluation restarts in its destination. The public step contains the settled state and ordered outputs. Its non-enumerable path lets verification count intermediate edges and the scheduler detect a group exit followed by immediate re-entry. No transient row starts work. The initial path has an empty input trace. A session delivers initial outputs once, before child completion or work.

Returning to a state with only a tag creates a cycle if another rule fires there. History metadata does not count as user data on charts that record history. On other machines `_history` is an ordinary field. States carrying data may make progress on repeat visits, so the runtime bounds each chain at 1,000 automatic transitions. Both failures throw `RangeError` before commit.

Relative timers, absolute deadlines and debounce share one timer declaration and scheduler. A timestamp serves as the deadline key. An accepted public event restarts a debounce on a stay, even when the fields compare equal. Private replies retain its due time. The virtual clock uses the same registration order as the actor.

A batch starts one service per distinct ID. The scheduler evaluates the selector once and uses the same ordered IDs to detect changes and launch work. It collects results in selection order. Each activation owns an `AbortController`. Parent cancellation reaches the whole batch. The first rejection cancels siblings independently of the parent. This uses abortable event listeners and `AbortSignal.reason`, with no dependency on `AbortSignal.any`. The simulator records a unique job number for each item.

A resource owns its receipt until the activation ends. A late acquisition releases its receipt immediately. Compensation uses an independent signal so cancellation cannot prevent cleanup. A failed release reports a `ReleaseFailed` with a single-use retry function. Keep retry handles outside persisted state and replay logs.

### State-owned requests and deadlines

The [payment](examples/payment.ts) table exposes `pay` and `cancel`. Both task rows share a failure transition. Each `match` checks the complete result union and narrows the value passed to each branch.

In [auto-save](examples/auto-save.ts), a write starts with draft A and can finish after an edit queues B. The actor applies the outcome to the latest fields of the same visit. In [checkout](examples/quote.ts), the request and its deadline run concurrently. A failed request leaves the original deadline armed.

A task named `quote` generates `quote.done` and `quote.fail`. A timer named `deadline` generates `deadline.after`. Ordinary events can still use names such as `task`, `after` or `done`. Renaming a service changes its recorded tags. Migrate stored traces if those names change. Use state workers for streams or dynamic subscriptions.

In [account](examples/account.ts), one state owns the profile, team permissions, a hint and a shared deadline. A selected input field defaults to its own restart key. The actor compares keys with `Object.is`, treats an absent field as `undefined` and honors an explicit selector instead. A task without either selector lasts for the visit. A reply consumes only its own activation. A changed team replaces permissions without reloading the profile or extending the deadline. The scheduler selects keys for the next state before committing or cancelling work. The session detaches outgoing scopes before abort listeners run and checks queued ownership again at delivery.

### Updating, restarting and releasing

| Input while active                     | State visit                      | Work                                                                                |
| -------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------- |
| Receive a progress chunk               | `stay`                           | Keep the request and original timeout.                                              |
| Receive a new query or retry           | `to("loading", ...)`             | Abort the old request and start a fresh visit, even with equal data.                |
| Select another room in a session       | `stay` with a different room key | Replace the room subscription. Keep the session watcher.                            |
| Queue text during a save               | `stay`                           | Finish the current write. Remember only the latest queued text.                     |
| Finish with a queued draft             | `to("saving", ...)`              | Start a new visit even for identical text. A paused actor waits for a reader.       |
| Lose the last reader without `start()` | Preserve visit                   | Release ordinary work. An opted-in single-reply task may finish.                    |
| Explicitly stop                        | Revoke existing handles          | Abort everything, including detached writes. Keep the last state for a later start. |

### Commit and delivery order

A nested send returns `queued` so earlier listeners and outputs can finish first. At delivery, the actor checks a captured action against its visit and a worker reply against its activation. A plain `send` uses the current state.

1. Run the mapper and destination parser. Select restart keys before cancelling work. A failure here leaves the current visit intact.
2. Detach outgoing work, publish the new state and abort the old scopes. Notify `waitFor` observers of the commit.
3. Call `onStep`, then subscribers, then output handlers. A child checks for completion after its outputs.
4. Drain queued messages before starting work for the surviving state.

`onStep` also sees refused and ignored attempts. Those attempts skip commit and subscriber notification. A direct mapper error reaches the caller. Queued and observer errors go to `onError`. If the reporter throws, the actor rethrows that error in a microtask so one observer cannot suppress later deliveries or prevent entry work.

### Views and subscriptions

A live view correlates one state with its action table and optional child views. `is` and `can` narrow the entire view. The latter tests for an own action key and never runs a mapper. The exhaustive `match` passes the same snapshot to a single arm. The receiver's narrowed leaf tags determine which handlers are required. A partial match subtracts the guaranteed handlers from the fallback's type. The snapshot changes when any child publishes, the state changes or the visit renews its methods.

React starts a component's session on its first committed subscription. Strict Mode subscription replay replaces the listener while keeping the session and its initial request. Insertion cleanup only marks the owner as detached. Passive unsubscribe stops a detached owner immediately, so user cleanup can update React state. For a still-mounted owner, a microtask releases the session only if no subscription returned. Server and discarded renders start no work. A shared actor still follows its own subscriptions and pin.

### Groups and children

The [player](examples/player.ts) uses `nest(initial, rows)(common)`. Only nested models import path resolution and history. The compiler first records every group's initial leaf and descendants, then resolves targets from the declaring scope outward. The resulting graph uses qualified leaf tags and ordinary events, so pure execution, replay and simulation use the same routes. Each activity declared by a group has one lifetime across its descendants. Sibling changes end leaf visits. Leaving the group cancels its activities and drops its child positions.

`history(group)` adds ordinary graph edges to the remembered leaves and falls back to the initial leaf. A transition leaving a remembered group records its leaf and fields under `_history` in the new state. History starts new visits from stored schema outputs. A persistence schema must decode these fields, just as it decodes the current leaf.

The flat `group(rows, common)` copies shared entries into each member row. Local entries win. The graph compiler collects rows that reuse one child declaration under the same name. A single row owns one child per visit, including self-entry. Multiple rows share one child while the parent remains in the set. Different declarations under one name fail at construction. The [editor](examples/editor.ts) keeps the deadline and pending save across tab changes.

A child has its own queue, state and work. Each actor binds its own services. A row declaration (`child`) compiles to a manual worker (`slot`) with private result handlers. The two forms share startup, cancellation and completion. Actor construction checks child names and task bindings across all rows before starting any work. The actor exposes borrowed handles through `children`. Closing a child revokes `at`, `send` and captured actions while preserving its last readable state. A retained UI view can still render the final snapshot with stale actions. Manual slots use `work`, `watch` or `each` to choose their lifetime and support a separate child per key.

In [checkout](examples/checkout.ts), `approved: "paid"` compiles to a private `approval.done.approved` edge. The reply carries the child's stored fields to the ordinary destination projector. The pure parent graph can replay this edge. Live actors reject public dispatch and manual workers cannot send another activity's reply. A manual slot instead maps child states to existing parent events.

The row key exposes a child in `useMachine` and `useActor`. The owning component also sees any manual slots named with `as`. Child commits replace that entry and notify the component without sending a parent event. Each render keeps its own snapshot. An `each` worker publishes a map keyed by the active IDs. The view omits inactive children, including during server rendering. React resolves child callbacks from the latest committed options, so rendering new props cannot restart a pending save.

A wait registered on a child sees its final commit before the child closes. The child completes after the last output and before work for the terminal state starts. Closure rejects unmatched waits with `Stopped`. A new wait on the closed handle also rejects, even if its last state matches. The parent queue checks the original worker's signal again at delivery. An earlier exit can therefore discard a queued result even if the parent has already returned to the same state. The session retains a completed child’s result until its owner exits. A completion targeting another group member keeps the same owner, so the child remains absent through pauses and transitions inside that group.

A [join](examples/socket.ts) gives several members one worker lifetime. Each member selects a terminal state. The session counts all unfinished members before starting any of them, so a synchronous completion sees every saved result. The last result submits one private reply with fields keyed by member name. The parent commits that result after the destination projector and selectors succeed, before abort listeners run. A rejected reply leaves the child closed and prevents saving the failed visit.

A pause captures the current child tree before cancelling its work. A resubscription starts new workers with those positions, including finished members. Unmounting a component that owns the parent stops the whole tree, including finishing tasks. A component observing a shared actor only releases its subscription. Explicit stop and owner exit discard the affected positions, including when a parent changes rows while paused.

The [tree codec](src/persist.ts) captures the active tree and completed results synchronously, then checks the serialized envelope with a schema at each node. A final member has no descendants. A completed set can remain under its owner only if its destination stays within the group. Restore seeds the first visit and its partial results. Pending tasks and relative delays restart. Absolute deadlines use the saved timestamps. Later child visits use the model’s original initial state. Manual slots and live resources stay outside the envelope.

## Verification and replay

`analyze` walks the declared table and can flag a state with no incoming path, even without payloads. A declared path can include a guard that never passes. `verify` executes sampled events, checks attempts before deduplication and keeps a shortest trace for each observed edge. Coverage distinguishes `stay` and re-entry on the same pair of tags.

For a goal such as returning to idle, the verifier walks observed edges backwards from every goal state. A `stranded` trace reaches a state outside that set. A missing event sample or an exhausted bound blocks this conclusion. A sample may still omit a value that would have let the user escape. A successful goal check means an escape exists in the sample. It cannot guarantee that a user or scheduler will take it.

Pure replay can accept both `quote.fail` and `quote.done` in one visit. The [simulator](src/simulate.ts) uses the actor session and replaces the service call with a pending handle. It can deliver only one reply for that activation. Each child has its own task registry and history. All descendants share a clock and a sequence of activation numbers. Child commands wrap the local send or settlement with the child name and visit identity at each level. The simulator records the activation number so replay rejects a stale settlement even after re-entry. Rejection at 1,999 ms leaves the original 2,000 ms deadline armed. The actor tests exercise native promises separately.

`explore` searches sampled commands breadth first. It replays prefixes instead of merging by state, because identical data can hide a spent task or a different remaining deadline. After each timer returns, outputs and newly started work are visible. The search checks invariants and queues each available send, settlement and sampled lifecycle action at that point. The current advance also continues uninterrupted in timer registration order for tied deadlines.

An interrupted advance records the absolute step count in `through`. Replay stops after that step, even between two timers with the same deadline. An advance costs one command regardless of how many timers it delivered. An intervening action costs one more. Bounds produce a partial report if they prevent checking an alternative. Manual workers and external I/O need separate integration tests. No in-memory actor can retract a write that a server already accepted.

## Bundle and authoring costs

### What each import includes

`pnpm run size` bundles compiled ESM for ES2022 browsers with esbuild, production minification and gzip level 9. Framework peers stay external. The package build checks the ES2022 standard library and DOM types. The [batch test](tests/batch.test.ts) separately exercises a host without `AbortSignal.any`.

| Consumer                        | Code included                                                                                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Table or actor without work     | Compiled rows and bound actions. The actor adds the queue, subscriptions and visit checks. Both omit the scheduler.                                                       |
| Pure table with a task or timer | The declaration brings its compiler and a reference to the shared scheduler, even during pure replay.                                                                     |
| Request actor                   | Adds cancellation, restart keys and private replies. The [benchmark](scripts/benchmark.mjs) checks that the child tree, manual workers, waits and validation stay out.    |
| Declared child                  | The first child installs a callback on shared session bindings to save positions on pause and discard them on exit. Named slots and declared children share a view store. |
| React `useMachine`              | Forwards callbacks from committed renders. A watch without a key skips key selection. Other adapters omit React forwarding.                                               |

The [bundle checks](scripts/size.mjs) run esbuild and Vite consumers with tasks and timers separately, together in both orders, and absent. They also verify that observing an actor omits actor creation.

Pure and live actions bind the compiled row directly. A live actor uses the action table itself to reject stale clicks at send and delivery. Each send queues a fresh record in insertion order. Clearing the queue on stop discards earlier sends, even if a callback immediately restarts the actor. Timers and tasks register separately so deadlines start first without a sort.

A refusal or emission supplies its own decision code. Only `emit` imports the output delivery loop. The actor calls it after subscribers through a non-enumerable symbol on the accepted step. Cloning the step preserves the data and drops that method. The [bundle checks](scripts/size.mjs) execute projection, refusal and ordered output delivery with esbuild and Vite.

`state<Fields>()` and `state(project)` share a small row builder with `schema(fields)`. TypeScript erases overloads, so bundlers had to keep the validator branch for every call to the original `state` function. Only the separate `schema` export imports the validation logic. Both forms use the same graph, entry hooks and actor. The [bundle checks](scripts/size.mjs) execute trusted rows in esbuild and Vite and check that the adapter and `ValidationError` are absent. They also exercise a validated row with Valibot.

### Historical measurements

Run `pnpm run benchmark` to build and execute five consumers from the current checkout. Add `--baseline` to build `14b14d6`, `c746100`, `e298929` and `ceb6286` from local Git history with the same compiler. The final column below records `9e00d86`. A fresh run uses your checkout for that column.

The [request](benchmarks/request.ts) includes the machine, actor and service. The harness cancels, checks the abort signal, retries, delivers an old result and tests fresh success and rejection separately.

Each cell shows minified bytes followed by gzip bytes. Payment and autosave include their entire example modules and the Valibot code they use.

| Consumer            | Original `14b14d6` | Reviewed `c746100` | Before schemas `e298929` | Shared overload `ceb6286` |      `9e00d86` |
| ------------------- | -----------------: | -----------------: | -----------------------: | ------------------------: | -------------: |
| Toggle              |      3,400 / 1,512 |      3,205 / 1,474 |            2,801 / 1,402 |             2,848 / 1,432 |  2,925 / 1,472 |
| Toggle with actor   |      9,597 / 4,126 |      6,910 / 3,097 |            5,970 / 2,826 |             6,017 / 2,860 |  6,444 / 3,020 |
| Cancellable request |     11,526 / 4,850 |      8,231 / 3,626 |            7,203 / 3,330 |             7,963 / 3,627 |  7,765 / 3,556 |
| Payment             |     12,432 / 5,148 |      9,871 / 4,233 |            9,241 / 4,100 |            12,397 / 5,208 | 12,988 / 5,453 |
| Autosave            |     12,307 / 5,104 |      9,698 / 4,168 |            8,710 / 3,903 |            12,086 / 5,093 | 12,677 / 5,329 |

At `9e00d86` the request was 556 gzip bytes above the 3,000-byte target. The shared graph and actor changes for child declarations add 184 gzip bytes over `30e4ff3`. The [benchmark](scripts/benchmark.mjs) checks the esbuild input list for the adapter and validator dependencies. The request uses `state<{ body: string }>()` and omits the adapter, Zod, Valibot, manual workers, timers, waits, children, verification and output delivery.

The same consumers measure the combined cost of live views, hierarchy, automatic transitions, and work ownership against `9e00d86` at `b6c3bd8`. Both columns use gzip bytes. The two React entries export only the component.

| Consumer                | `9e00d86` | `b6c3bd8` | Change |
| ----------------------- | --------: | --------: | -----: |
| Toggle                  |     1,472 |     1,516 |    +44 |
| Toggle with actor       |     3,020 |     2,686 |   -334 |
| Cancellable request     |     3,556 |     4,420 |   +864 |
| Payment                 |     5,453 |     6,613 | +1,160 |
| Autosave                |     5,329 |     6,499 | +1,170 |
| React autosave editor   |     6,474 |     7,653 | +1,179 |
| React editor with child |     8,411 |     9,830 | +1,419 |

The actor without work drops the scheduler. Async consumers pay for the scheduler, private result handling, and the input restart key. Schema consumers also pay for preserving unchanged fields after validation. At `b6c3bd8` the [size check](scripts/size.mjs) compared players with identical graph edges and a buffering deadline. The flat spread took 3,476 gzip bytes, and the nested form took 4,287 (+811) including path resolution and history. Flat models exclude the nested compiler even when they use `group`.

At `b6c3bd8` exporting `machine,actor,on` cost 4,117 gzip bytes (down from 4,251 at `c97e1b9` and up from 3,666 at `9e00d86`). Plain manual workers exclude React callback forwarding and child views. Separate esbuild checks verify that `when`, time, resource, and batch code only enter bundles that use their respective declarations.

### Upload and React bundle targets

The supplied browser fixtures used identical source and exports for both packages at `1414534`. The four-component bundle includes upload, undo, the search race, and video. Both runs used esbuild 0.28.2, minified production ES2022 ESM, and gzip level 9. React, React DOM, icons, and video asset bytes are excluded. The harness also executed the pure and actor upload paths through cancellation, failure, retry, and success.

| Consumer              | `9e00d86` | `1414534` | Change | Target | Over target |
| --------------------- | --------: | --------: | -----: | -----: | ----------: |
| Pure upload           |     1,488 |     1,540 |    +52 |  1,228 |         312 |
| Upload actor          |     3,034 |     2,717 |   -317 |  2,560 |         157 |
| React upload          |     4,546 |     4,254 |   -292 |  4,096 |         158 |
| Four React components |     7,861 |     8,808 |   +947 |  7,168 |       1,640 |

The pure path includes graph validation, ordered choices, primitive argument handling, bound `next` methods and hooks for settling transitions. React pays for committed callback forwarding and the subscription lifetime. The combined workload also uses the scheduler, task and timer compilers and flat group spreads. It omits the nested compiler, child management, manual workers, automatic rules, absolute deadlines, batches and resources.

### Cost of child declarations

The comparison at `9e00d86` bundles only `openEditor` and `openCheckout` as browser ESM with esbuild 0.28.2, ES2022 and production minification. Both versions use the same autosave machine, Valibot 1.6.0 and public child handles. The baseline uses `across`, `on`, manual slots and getters on `30e4ff3`. Each cell lists minified, gzip level 9 and Brotli bytes with Node 24.18.1.

| Workflow |    Manual on `30e4ff3` |       Row declarations |
| -------- | ---------------------: | ---------------------: |
| Editor   | 15,614 / 6,490 / 5,880 | 17,594 / 7,230 / 6,581 |
| Checkout |  9,578 / 4,334 / 3,917 | 11,073 / 4,864 / 4,424 |
| Together | 16,349 / 6,730 / 6,115 | 17,949 / 7,359 / 6,699 |

Together the row declarations add 629 gzip bytes over `30e4ff3` and 222 over the reviewed recursive implementation (`d1fd31d`). The manual examples using `slot` measure 17,000 / 6,980 / 6,349 bytes, up 250 gzip bytes over `30e4ff3`. Both esbuild and Vite omit the row compiler for manual slots. Graph registration and actor bindings add 40 gzip bytes to the pure toggle and 160 to 186 to the four live workflows without children. The explorer and snapshot codec remain separate imports.

### Authoring the same workflows

After a build, `node scripts/authoring.mjs --baseline` counts every non-whitespace character in the complete example modules, including imports, service bindings and output handlers. All five versions implement the same workflows. Giving validated rows their own export adds three characters across both examples.

| Field declarations                | Payment | Autosave | Combined |
| --------------------------------- | ------: | -------: | -------: |
| Descriptors `14b14d6`             |   1,262 |      824 |    2,086 |
| Projectors `c746100`              |   1,249 |      930 |    2,179 |
| String helper `e298929`           |   1,153 |      849 |    2,002 |
| Shared `state` overload `ceb6286` |   1,189 |      950 |    2,139 |
| Separate `schema` export          |   1,190 |      952 |    2,142 |

## Design comparisons

### Reproduce the comparisons

`pnpm run compare` reads the sibling projects `mini-fsm`, `blog`, `turn-v1`, `turn-v2` and `waystate`. Set `FSM_PROJECTS` to their parent directory if you use a separate worktree. The script runs the blog’s auto-save machine with the local mini-fsm checkout. Results depend on those revisions.

`pnpm run corpus` checks a separate set of [recorded workflows](CORPUS.md#reproduce-a-case). It verifies the source digests and replays models of the supplied schedules, including historical bugs.

1. Begin A, queue B, remove the last subscriber, resolve A, then subscribe again. The Turn v1 example aborts A and issues A, A, B across the two mounts. Mini-fsm and this prototype issue A, B. The prototype needs no revision counter for equal drafts. This counts calls to a controlled service, with no claim about server-side commits.
2. Cancel a request, repeat it with the same input and deliver the old response first. Waystate, Turn v2 and the prototype retain only the fresh result. The prototype also rejects an old cancel button and keeps the response event private.
3. The packed consumer explores autosave with two draft values, one empty, plus save, success, failure and retry. It visits 11 distinct data states across four tags, makes 66 attempts and replays all nine edges. Actor tests cover scheduling and late delivery separately.

### What each local design contributes

The file names below are relative to the original `understudy-build` directory. The blog contains uses of mini-fsm. Openfacts contains a separate implementation.

| Design and evidence                                                         | Keep                                                                                                                                                     | Tradeoff                                                                                                                                                                                                                |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `turn-v1/src/edge.ts`, `machine.ts`, `verify.ts`                            | One statically named target per branch. Narrow source, event, result, refusal and output together. Use ordinary private events for replay.               | The literal table must survive inference. Use `Model` at generic boundaries and `ActorOf<typeof model>` for concrete consumers.                                                                                         |
| `turn-v2/src/model.ts`, `run.ts`                                            | Let the editor complete only the next legal methods, including after a loop. Bind live calls to a visit.                                                 | A method on every snapshot complicates serialization. Keep methods on a separate view of plain data.                                                                                                                    |
| `waystate/src/machine.ts`, `run.ts`                                         | Use `at(tag)` to capture a live action. Let reusable pure inputs branch.                                                                                 | An ordered fallback needs a separate `skip`. A refusal such as “locked” must end the decision even when a fallback exists.                                                                                              |
| `mini-fsm/src/actor.ts`, `tests/core/invoke.test.ts`                        | Finish an active mutation on unmount and pause the next one. Keep typed outputs, schema boundaries and optional adapters.                                | A separate row-level list of targets duplicates what the event already says. Reference equality cannot distinguish an accepted no-op from a refusal.                                                                    |
| `detent/src/tasks.ts`, `actor.ts`                                           | A task can report an event or release a resource. Timeouts and replies use the same event path.                                                          | Restarting on data changes reconnects a stream when its own messages update the state.                                                                                                                                  |
| `detent-v2/src/actor.ts`, `explore.ts`, `simulate.ts`                       | Track work independently. Keep settled work spent, test time deterministically and look for states that lose every path to a goal.                       | Deriving the entire graph from samples hides unvisited branches. A child runs within an existing worker lifetime.                                                                                                       |
| `stator/src/actor.ts`, `examples/session.ts`                                | A shared scope can own a socket across several states. Read its latest narrowed state and wait for typed destinations.                                   | Use explicit membership instead of interpreting dots in application names. Private replies stay off the public actor.                                                                                                   |
| `latch/src/transitions.ts`, `graph.ts`, `actor.ts`                          | Inspect graph structure without executing mappers. Share a clock with tests. Release resources acquired after exit.                                      | Layered parent data and least-common-ancestor exit order solve real hierarchical problems. They add cost to every definition if included in a flat model.                                                               |
| `latch-v2/src/actor.ts`, `clock.ts`, `tests/hostile.test.ts`                | Separate `stay` and re-entry. Serialize sends through one queue. Test exceptions and cancellation explicitly.                                            | Nested groups and history add code. Keep the compiler behind an explicit import, with separate child machines for independent work.                                                                                     |
| `openfacts/packages/machine/src/Machine.ts`, `apps/web/src/explore/drag.ts` | Check ownership again when work leaves the mailbox. Separate outputs from the stored state. Treat a stream and a one-shot result as different contracts. | Requiring every row to spell out every ignored event helps protocol audits but scales poorly for sparse UI tables. This prototype exposes ignored attempts to transition rules. It does not require the Effect runtime. |

The source, tests, adapters and packaging start from the local Turn v1 revision `98964e1`. The prototype changes the transition semantics and public result types. It runs independently. No existing package or application has been migrated.
