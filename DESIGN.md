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

### One table, two ways to call it

Start with `machine(initial, rows)` to infer state and event types. Add `[task]` or `[after]` to the row that owns a request or a deadline. Use the explicit contract form when the application already has tagged unions or needs to mark ordinary worker events private.

The table compiles to ordered branches and declared edges. A mapper computes the destination fields and optional outputs. It cannot redirect an edge. A single evaluator drives strict calls, dynamic attempts, fluent methods, `can`, actors, replay and verification. A plain state stays suitable for a database column, optimistic locking, a UI selector or a test fixture.

An event that does nothing has three possible meanings. No handler gives `ignored`. A domain guard gives `refused` with its exact reason. A successful `stay` can emit a receipt even when the data is unchanged. Each outcome is observable without comparing objects.

### Let the destination define the input

Turn v2's useful observation is that the caller already knows where `pay` goes. If `paying` stores an invoice, `pay: "paying"` can require that invoice. The author declares `const invoice = state({ invoice: "string" })` once. The same definition types the public method, filters the fields copied at entry, and supplies the invoice to the bank with `input: "invoice"`. A private result or timeout has no caller, so its bare destination takes fields from the latest state of that visit. Use `to` for renamed fields, computations or values from a reply. All uses of a public event must accept the same input.

Two ideas came from schema libraries. [Valibot pipelines](https://valibot.dev/guides/pipelines/) compose small functions that can be imported separately. Here, the `task` and `after` symbols each bring their own compiler. [ArkType definitions](https://arktype.io/docs/intro/your-first-type) show how much TypeScript can infer from a literal. Here, the only field syntax beyond a normal object is a trailing question mark for optional data. A custom `field<T>()` carries a type without a decoder.

We exercised a parsed signature language and generic row builders against the same payment and autosave tests. The parser repeated the grammar in TypeScript and JavaScript. Generic rows kept the runtime small but still needed explicit identity mappers to copy fields. Inferring every field from incoming callbacks also lost context on cycles. Declaring fields at the destination breaks the cycle and leaves ordinary TypeScript expressions in each row.

Run `pnpm size` to compare the complete [explicit payment](benchmarks/table-payment.ts) and [autosave](benchmarks/table-auto-save.ts) callers with their [inferred payment](examples/payment.ts) and [autosave](examples/auto-save.ts) equivalents. Both pairs import the library as `f`. The inferred versions cut non-whitespace source characters from 2,492 to 2,086 and add 255 bytes to the combined gzip bundle for field projection and checks (5,141 to 5,396 bytes).

TypeScript checks a nested `f.stay` call before it has inferred its sibling rows. A row callback gives the compiler a second pass. In `saving: on => on(f.state(…), …)`, the compiler infers the `edit` payload from the direct rows and the source fields from the inline `f.state` call. It can reuse those inputs for several handlers regardless of row order. For one event, `f.stay(draft, map)` is shorter. When a named destination supplies the input, both forms copy and check the same fields. A mapper annotation supplies only a static type.

The type checker then checks each row against its source and named destinations. Checking every state as a possible destination hit the compiler's instantiation limit on a 320-row cycle. `pnpm check` installs the tarball and checks that cycle, a misspelled target and the emitted declarations in a second project on three TypeScript versions.

### What each import includes

`pnpm size` bundles the compiled ESM with esbuild 0.28.2 for ES2022 browsers, minifies it and measures gzip level 9. Framework peers stay external. Each row is a separate bundle. The editor includes the component and its model.

| Imports or example                                     | Before (gzip bytes) | Now (gzip bytes) |
| ------------------------------------------------------ | ------------------: | ---------------: |
| `machine`                                              |               2,048 |            1,457 |
| `machine, after`                                       |               2,054 |            1,808 |
| `machine, task`                                        |               2,054 |            1,911 |
| `machine, actor`                                       |               4,469 |            4,068 |
| `machine, after, task, actor`                          |               4,480 |            4,614 |
| `machine` with React `useMachine`                      |               4,924 |            4,521 |
| [React autosave editor](examples/auto-save-react.tsx)  |               5,844 |            5,963 |
| `machine, group`                                       |                     |            1,638 |
| `machine, actor, child`                                |                     |            4,653 |
| `machine, actor, group, child`                         |                     |            4,831 |
| [React editor with a child](examples/editor-react.tsx) |                     |            6,828 |
| All root exports                                       |               5,294 |            5,776 |

A machine reads the symbols on each row. Only the matching symbol can reach its private compiler. The registry must stay private and code must never enumerate it. This lets a bundler discard an unused symbol and its registration together. The [door example](README.md#typed-state-machines) costs 1,502 bytes gzipped and includes neither compiler.

A plain `useMachine` shares the actor's work and cancellation logic while omitting `send`, `can` and `waitFor`. Adding a child includes its dispatch methods. The parent still needs no waiters. An existing actor needs only the subscription adapter from `useActor`. The public `actor` still supports work selected at runtime through options such as `each` and `watch`.

`pnpm check` executes the minified esbuild and Vite bundles with neither activity, each activity alone and both declaration orders. It also checks that observing an actor omits actor creation.

### State-owned requests and deadlines

[Payment](examples/payment.ts) previously declared seven events, marked five private and converted both request failures to events. The public contract now declares just `pay` and `cancel`. The two task rows share a failure transition. Each `match` checks the complete result union and narrows the value passed to each branch. The worker returns the service promise directly.

[Autosave](examples/auto-save.ts) dropped three private declarations and the timer worker. A task may start with draft A and finish after an edit queues B. The actor starts the request with A, then applies its outcome to the latest fields of the same visit. The [quote](examples/quote.ts) needs a request and a deadline to run together. Each gets its own cancellation scope.

The symbol keys `[task]` and `[after]` leave ordinary names such as `task`, `after` and `done` available to the domain. The compiler reserves only the generated event names for that machine. Renaming a state changes its recorded outcome tags. Migrate stored traces if those names change. Each row supports one deadline and one task or ordinary worker. Use ordinary workers for streams and dynamically scheduled events.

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

`pnpm compare` reads the sibling implementations. `pnpm corpus` reads the sibling replay documents. It bundles their source in memory. It pairs the blog's actual autosave definition with local mini-fsm 0.9.0. Turn v1's own comparison pins 0.8.0, so that comparison alone would describe a different build.

1. Begin A, queue B, remove the last subscriber, resolve A, then subscribe again. The Turn v1 example aborts A and issues A, A, B across the two mounts. Mini-fsm and this prototype issue A, B. The prototype needs no revision counter for equal drafts. This counts calls to a controlled service, with no claim about server-side commits.
2. Cancel a request, repeat it with the same input and deliver the old response first. Waystate, Turn v2 and the prototype retain only the fresh result. The prototype also rejects an old cancel button and keeps the response event private.
3. The packed consumer explores autosave with two draft values, one empty, plus save, success, failure and retry. It visits 11 distinct data states across four tags, makes 66 attempts and replays all nine edges. Actor tests cover scheduling and late delivery separately.

The bounded checker treats worker replies as possible events. It may show a reply ordering that a real clock or one-shot task excludes. The virtual clock controls scheduled callbacks. Native promises still settle on the host microtask queue. No in-memory actor can retract a write that a server already accepted.

## Recommendation

Use one table syntax for both patterns in the [corpus study](CORPUS.md). A quote must be priced before checkout, so its rows expose different actions. A dashboard can update the visible games and scores with `stay` in a single row. The [live example](examples/scoreboards.ts) keeps one subscription per game without enumerating combinations of games as states.

`each` gives one scope to each continuously present key. `interleave` checks concrete delivery orders and returns replayable evidence. Keep these primitives separate from storage guarantees. The in-memory actor owns callback lifetimes and cannot determine whether a remote service applied a write.

Keep the prototype private while measuring adoption and update costs in a real client. The corpus includes hand-written schedules with deliberate application bugs. It provides concrete API pressure and regression coverage, without production performance data.
