# Which design to build

Use Turn v1's transition table as the foundation. Add Turn v2 and Waystate's state-specific methods, Latch v2's explicit choice between updating and re-entering, mini-fsm's ability to finish a write after unmount, and detent v2's check for states that cannot reach a goal.

The target is a TypeScript developer building workflows such as search, queued writes, checkout and editor interactions. The local blog's `implicit-state-machines.mdx` describes roughly 110 UI flows and no need for hierarchical or parallel regions in that audit. That is a good reason to optimize for flat workflows here. It is a small basis for claims about other domains.

**The main design decision is who owns a lifetime.** A state tag answers which fields and actions are legal. A visit answers whether a captured action still belongs to this occurrence of the state. An activity can end earlier when its key changes, or span several rows as a watcher. A view can stop observing while a write is still running. Conflating those four facts causes dropped saves, duplicate requests or stale callbacks.

## What each local design contributes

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
| `latch-v2/src/actor.ts`, `clock.ts`, `tests/hostile.test.ts`                | Separate `stay` and re-entry. Serialize sends through one queue. Test exceptions and cancellation explicitly.                                            | A broad statechart API also needs history, region completion, synchronization and supervision semantics. Keep those together in a separate design.                                                                      |
| `openfacts/packages/machine/src/Machine.ts`, `apps/web/src/explore/drag.ts` | Check ownership again when work leaves the mailbox. Separate outputs from the stored state. Treat a stream and a one-shot result as different contracts. | Requiring every row to spell out every ignored event helps protocol audits but scales poorly for sparse UI tables. This prototype exposes ignored attempts to transition rules. It does not require the Effect runtime. |

The source, tests, adapters and packaging start from the local Turn v1 revision `98964e1`. The prototype changes the transition semantics and public result types. It runs independently. No existing package or application has been migrated.

## Decisions that must agree

### One table from a toggle to a payment

Use `machine(initial, rows)`. A string names a destination, `to` maps its fields and `stay` keeps the visit. A row key names an event unless its value is a `task` or `after` declaration. The same row syntax works in `machine<Contract>()({ initial, states, internal })` when an existing application owns the unions. The object form also lets inferred machines mark worker events private.

The [payment](examples/payment.ts) actor takes `tasks: { pay, confirm }` directly. The state names describe what the user sees. Service names describe what the application supplies. A public `pay` in idle and a service called `pay` in paying can coexist. Each declared task needs one binding. The compiler reserves its generated outcome tags and checks every branch of a finite result. A recorded `pay.done` carrying `"challenged"` selects only the confirming state, including through emitted declarations.

### Selecting fields

`state<Fields>()` supplies the source type for a direct row. TypeScript erases the fields. Supply required data with a mapper. A bare destination with only optional fields takes no payload unless a projector consumes it. The table also checks that the actual source provides every field read by an extracted task or timer selector.

A projector such as `state(({ file }: { file: string }) => ({ file }))` selects fields from trusted data. For runtime checks, `schema(fields)` accepts a synchronous [Standard Schema v1](https://standardschema.dev/schema). The application chooses how to handle strings, booleans, defaults, nested fields and extra keys. The library shares the protocol with [persistence](src/persist.ts) and has no validator dependency.

The schema input describes the fields an action sends. The output describes the fields a guard, task or view reads. A bare transition passes the event fields, or the latest source fields for a private reply, without the machine tag. A mapper supplies the input explicitly. The same entry function parses bare transitions, `to`, `stay` and `emit` before publishing a state or delivering outputs. Each accepted decision runs the parser once. Initial states and restored snapshots already contain the output.

The machine spreads the parsed record into a new state and adds `_tag`. Object spread skips non-enumerable fields, so the adapter rejects them before the commit. The validation path identifies the offending string or symbol key. Only the top level is copied.

A schema issue throws `ValidationError` with the original paths. A queued send or private reply reports the error through the actor's `onError`. A refusal carries a typed business reason and never calls the destination parser. The [schema tests](tests/schema.test.ts) exercise both paths and replay invalid input through the simulator.

A transition must finish synchronously. Standard Schema lets a validator return a promise, so the machine can only detect that case after calling it. It observes a returned rejection and throws a synchronous `TypeError`. A validator can start additional work internally. In Zod 4.6.7 a throwing async transform ran twice and left the first rejection outside the returned promise. Keep state schemas synchronous and free of side effects. Run asynchronous checks at the boundary before dispatch.

[Payment](examples/payment.ts) uses `schema(v.object({ invoice: v.string() }))` for every state that carries an invoice. In [autosave](examples/auto-save.ts), TypeScript checks the `saving` row before inferring its siblings. The `stay` mapper therefore uses `v.InferInput<typeof fields>` for the edit event. The saving schema checks both the current draft and the optional queued draft, including empty strings.

After a build, `node scripts/authoring.mjs --baseline` counts every non-whitespace character in the complete example modules, including imports, service bindings and output handlers. All five versions implement the same workflows. Giving validated rows their own export adds three characters across both examples.

| Field declarations                | Payment | Autosave | Combined |
| --------------------------------- | ------: | -------: | -------: |
| Descriptors `14b14d6`             |   1,262 |      824 |    2,086 |
| Projectors `c746100`              |   1,249 |      930 |    2,179 |
| String helper `e298929`           |   1,153 |      849 |    2,002 |
| Shared `state` overload `ceb6286` |   1,189 |      950 |    2,139 |
| Separate `schema` export          |   1,190 |      952 |    2,142 |

### What each import includes

`pnpm run size` bundles the compiled ESM with esbuild 0.28.2 for ES2022 browsers, minifies it and measures gzip level 9. Framework peers stay external. Each activity declaration brings its own compiler, which the machine calls while building the row. `pnpm run check` executes the esbuild and Vite bundles with neither activity, each activity alone and both declaration orders, and verifies that observing an actor omits actor creation.

Each task or timer supplies its own code for starting work. The session owns the queue, visits, delivery order, subscriptions and cancellation in all cases. `waitFor(app, tag)` observes commits through a private channel. Explicit imports for `on`, `across` and `keyed` add a call around each manual worker configuration. They let a request omit stream cleanup, watch membership and keyed reconciliation. Named tasks still take a plain object of services.

Pure and live actions now bind the compiled row directly. A live actor uses the action table itself to reject stale clicks at send and delivery. Each send queues a fresh record in insertion order. Clearing the queue on stop discards earlier sends, even if a callback immediately restarts the actor. Timers and tasks register separately so deadlines start first without a sort.

A refusal or emission supplies its own decision code. Only `emit` imports the output delivery loop. The actor calls it after subscribers through a non-enumerable symbol on the accepted step. Cloning the step preserves the data and drops that method. The [bundle checks](scripts/size.mjs) execute projection, refusal and ordered output delivery with esbuild and Vite.

`state<Fields>()` and `state(project)` share a small row builder with `schema(fields)`. TypeScript erases overloads, so bundlers had to keep the validator branch for every call to the original `state` function. Only the separate `schema` export imports the validation logic. Both forms use the same graph, entry hooks and actor. The [bundle checks](scripts/size.mjs) execute trusted rows in esbuild and Vite and check that the adapter and `ValidationError` are absent. They also exercise a validated row with Valibot.

Run `pnpm run benchmark --baseline` with `14b14d6`, `c746100`, `e298929` and `ceb6286` available locally. The script extracts the earlier sources into temporary directories, builds all five revisions with the installed compiler and bundles consumers through the public package exports. Run `pnpm run benchmark` for the current package alone. Both commands execute the minified code. The [request](benchmarks/request.ts) includes the machine, actor and injected service; it cancels, checks the abort signal, retries, delivers an old result and tests fresh success and rejection separately.

Each cell shows minified bytes followed by gzip bytes. Payment and autosave include their entire example modules and the Valibot code they use.

| Consumer            | Original `14b14d6` | Reviewed `c746100` | Before schemas `e298929` | Shared overload `ceb6286` |        Current |
| ------------------- | -----------------: | -----------------: | -----------------------: | ------------------------: | -------------: |
| Toggle              |      3,400 / 1,512 |      3,205 / 1,474 |            2,801 / 1,402 |             2,848 / 1,432 |  2,848 / 1,432 |
| Toggle with actor   |      9,597 / 4,126 |      6,910 / 3,097 |            5,970 / 2,826 |             6,017 / 2,860 |  6,017 / 2,860 |
| Cancellable request |     11,526 / 4,850 |      8,231 / 3,626 |            7,203 / 3,330 |             7,963 / 3,627 |  7,289 / 3,372 |
| Payment             |     12,432 / 5,148 |      9,871 / 4,233 |            9,241 / 4,100 |            12,397 / 5,208 | 12,511 / 5,267 |
| Autosave            |     12,307 / 5,104 |      9,698 / 4,168 |            8,710 / 3,903 |            12,086 / 5,093 | 12,199 / 5,148 |

The unchanged request saves 255 gzip bytes by omitting the adapter. It remains 372 bytes above the 3,000-byte target. The [benchmark](scripts/benchmark.mjs) checks the esbuild input list for the adapter and validator dependencies. The request uses `state<{ body: string }>()` and omits the adapter, Zod, Valibot, manual workers, timers, waits, children, verification and output delivery.

### State-owned requests and deadlines

[Payment](examples/payment.ts) previously declared seven events, marked five private and converted both request failures to events. The public contract now declares just `pay` and `cancel`. The two task rows share a failure transition. Each `match` checks the complete result union and narrows the value passed to each branch. The worker returns the service promise directly.

[Autosave](examples/auto-save.ts) dropped three private declarations and the timer worker. A task may start with draft A and finish after an edit queues B. The actor starts the request with A, then applies its outcome to the latest fields of the same visit. The [quote](examples/quote.ts) needs a request and a deadline to run together. Each gets its own cancellation scope.

A task named `quote` generates `quote.done` and `quote.fail`. A timer named `deadline` generates `deadline.after`. Ordinary events can still use names such as `task`, `after` or `done`. Renaming a service changes its recorded tags. Migrate stored traces if those names change. Use state workers for streams or dynamic subscriptions.

In [account](examples/account.ts), one state owns the profile, team permissions, a hint and a shared deadline. The session checks each selector against the latest committed data. A reply consumes only its own activation. A changed team replaces permissions without reloading the profile or extending the deadline. The session detaches outgoing scopes before abort listeners run and checks queued ownership again at delivery.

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

A bound action returns its own step, `stale` if its visit has ended, or `queued` if another step is in progress. Returning a step for a nested send would require executing it before earlier listeners and outputs finish. If an earlier event ends the visit, the actor discards the queued action. A direct mapper exception leaves the state untouched. A queued exception goes to the error handler and the actor can process the next message.

The distinction between pause and exit matters in React Strict Mode. A temporary unsubscribe can happen between render and a button click without a new render. A regression test captures the method during render and clicks it after that cycle. Worker replies still have their own cancellation check, independent of the public handle.

### Groups and children

A group expands shared events into each member row before the machine compiles. The nearest handler wins. That keeps the same edges visible to `step`, `next`, `analyze` and `verify`. A group introduces no new state tag. Its `tags` also define a watch that spans several visits, as in the [editor](examples/editor.ts).

A child has its own queue, state and work. Its parent chooses when to start and abort it through `work`, `watch` or `each`. One child definition can serve many parents. Each active parent and key gets a distinct child. Readers can observe and send events, while the parent alone can start or stop it.

An `as` name exposes a direct child in the `useMachine` view. Child commits replace that entry and notify the component without sending a parent event. Each render keeps its own snapshot. An `each` worker publishes a map keyed by the active IDs. The view omits inactive children, including during server rendering. React resolves child callbacks from the latest committed options, so rendering new props cannot restart a pending save.

A state named in `done` completes the child after the last output and before any work for that state starts. The parent queue checks the original worker's signal again at delivery. An earlier exit can therefore discard a queued result even if the parent has already returned to the same state. A completed child stays closed until a new worker starts.

Verify the two models separately and include the mapped results among the parent event samples. A parent snapshot records its own state only. Use [actor tests](tests/child.test.ts) for cancellation, output order and delivery across machines.

### Two different graphs

`analyze` walks the declared table and can flag a state with no incoming path, even without payloads. A declared path can include a guard that never passes. `verify` executes sampled events, checks attempts before deduplication and keeps a shortest trace for each observed edge. Coverage distinguishes `stay` and re-entry on the same pair of tags.

For a goal such as returning to idle, the verifier walks observed edges backwards from every goal state. A `stranded` trace reaches a state outside that set. A missing event sample or an exhausted bound blocks this conclusion. A sample may still omit a value that would have let the user escape. A successful goal check means an escape exists in the sample. It cannot guarantee that a user or scheduler will take it.

## Evidence and limits

`pnpm run compare` reads the sibling implementations (set `FSM_PROJECTS` to their parent directory in a separate worktree). `pnpm run corpus` reads the sibling replay documents and bundles their source in memory. It pairs the blog's actual autosave definition with local mini-fsm 0.9.0; Turn v1's own comparison pins 0.8.0, so that comparison alone would describe a different build.

1. Begin A, queue B, remove the last subscriber, resolve A, then subscribe again. The Turn v1 example aborts A and issues A, A, B across the two mounts. Mini-fsm and this prototype issue A, B. The prototype needs no revision counter for equal drafts. This counts calls to a controlled service, with no claim about server-side commits.
2. Cancel a request, repeat it with the same input and deliver the old response first. Waystate, Turn v2 and the prototype retain only the fresh result. The prototype also rejects an old cancel button and keeps the response event private.
3. The packed consumer explores autosave with two draft values, one empty, plus save, success, failure and retry. It visits 11 distinct data states across four tags, makes 66 attempts and replays all nine edges. Actor tests cover scheduling and late delivery separately.

Pure replay can accept both `quote.fail` and `quote.done` in one visit. The [simulator](src/simulate.ts) uses the actor session and replaces the service call with a pending handle. It can deliver only one reply for that activation. The simulator records the activation number so replay rejects a stale settlement even after re-entry. Rejection at 1,999 ms leaves the original 2,000 ms deadline armed. The actor tests exercise native promises separately.

`explore` searches sampled commands breadth first. It replays prefixes instead of merging by state, because identical data can hide a spent task or a different remaining deadline. After each timer returns, outputs and newly started work are visible. The search checks invariants and queues each available send, settlement and sampled lifecycle action at that point. The current advance also continues uninterrupted in timer registration order for tied deadlines.

An interrupted advance records the absolute step count in `through`. Replay stops after that step, even between two timers with the same deadline. An advance costs one command regardless of how many timers it delivered. An intervening action costs one more. Bounds produce a partial report if they prevent checking an alternative. Manual workers and external I/O need separate integration tests. No in-memory actor can retract a write that a server already accepted.

## Recommendation

Use one table syntax for both patterns in the [corpus study](CORPUS.md). A quote must be priced before checkout, so its rows expose different actions. A dashboard can update the visible games and scores with `stay` in a single row. The [live example](examples/scoreboards.ts) keeps one subscription per game without enumerating combinations of games as states.

`each` gives one scope to each continuously present key. `interleave` checks concrete delivery orders and returns replayable evidence. Keep these primitives separate from storage guarantees. The in-memory actor owns callback lifetimes and cannot determine whether a remote service applied a write.

Keep the prototype private while measuring adoption and update costs in a real client. The corpus includes hand-written schedules with deliberate application bugs. It provides concrete API pressure and regression coverage, without production performance data.
