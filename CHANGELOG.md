# @understudy-build/fsm

## 0.3.1

### Patch Changes

- [#38](https://github.com/understudy-build/fsm/pull/38) [`4bad50b`](https://github.com/understudy-build/fsm/commit/4bad50bc9896268a3691d99b1da1118c136172fc) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - End borrowed work as soon as its resource is detached, even when the same step ends the lender. A child that lent a connection and was declared before its borrower closed it first, so a last message such as `unlock` was lost.

- [#38](https://github.com/understudy-build/fsm/pull/38) [`4bad50b`](https://github.com/understudy-build/fsm/commit/4bad50bc9896268a3691d99b1da1118c136172fc) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Run `f.call` and borrowed `f.run` work in React's `useMachine`. In development, a component with either threw "Unknown task binding".

- [#40](https://github.com/understudy-build/fsm/pull/40) [`d81c89d`](https://github.com/understudy-build/fsm/commit/d81c89d9d735625012769e6ce5699adab7e48cc4) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Say in the timer guide what each timer does when a paused `run: "observed"` actor resumes. `f.after` and `f.debounce` start their full delay again, and `f.deadline` keeps its timestamp.

## 0.3.0

### Minor Changes

- [#33](https://github.com/understudy-build/fsm/pull/33) [`d92af61`](https://github.com/understudy-build/fsm/commit/d92af61a8f589ad4c54cbe5f70560176b51cff48) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Import `* as f` from `@understudy-build/fsm` to declare work on an externally owned socket or player.
  Name it with `f.resource`, then use `f.watch(link)`, `f.run(link)` or `f.call(link)` in the machine. Supply `f.slot()` through the
  actor's `resources` option and use `slot.attach(value)` to replace the current resource. A watch
  follows replacements, a run waits for availability, and a call starts once when a transition
  returns `f.start("play", data)` or `f.start({ write: text }, data)`.

  For a call that needs no resource, use `f.call(work, options)`.

  Use `f.match` to decide once and route by the result's `kind`.
  You can also use `f.match(value, cases)` to handle a tagged value immediately.

  **Breaking change**. Replace the former activity helper `resource` with `f.acquire` for work that must release a receipt.

- [#34](https://github.com/understudy-build/fsm/pull/34) [`932ff47`](https://github.com/understudy-build/fsm/commit/932ff472577415cfa313c5be09ca1fcd7c41fdae) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - **Breaking change**. Import core operations and types from `@understudy-build/fsm`. The
  `/activities`, `/compose`, `/workflow`, `/resources`, `/persist`, `/verify` and `/inspect`
  entry points are gone. Use `import * as f from "@understudy-build/fsm"` and access
  operations such as `f.watch` and `f.verify` directly. Framework and visual editor imports stay the same.

  Pass a resource to `f.call`, `f.run` or `f.watch` to borrow it. For example,
  `f.run(video)(play, options)` waits for the video before calling `play`.
  Ordinary operations such as `f.run(fetchPost, options)` omit the borrowing runtime.

  Bundles that use timers, calls or watches without tasks now omit the code that reserves
  task promises for a send.

- [#35](https://github.com/understudy-build/fsm/pull/35) [`3d1226a`](https://github.com/understudy-build/fsm/commit/3d1226a177d7e62f897919ff3cdffc5f07d55388) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Use `f.select(view, target)` to read a view only when it matches a state, nested prefix
  or group. A missing child or a different state returns `undefined`. For example,
  `f.select(view.children.draft, "saving")?.data.queued` reads a queued edit during a save.

### Patch Changes

- [#30](https://github.com/understudy-build/fsm/pull/30) [`4485b80`](https://github.com/understudy-build/fsm/commit/4485b809e9a2170e6a6aba8c081d2174f295ded6) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Explain how tasks route resolved values and exceptions, how observed actors restart watches, and how to choose an owner by lifetime.

## 0.2.0

### Minor Changes

- [#20](https://github.com/understudy-build/fsm/pull/20) [`7a0046f`](https://github.com/understudy-build/fsm/commit/7a0046f620f38c96f0259b93e67a4f3a8c70e69d) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Report an async mapper as a type error in inferred tables. Before, `f.to("full", async () => ...)` stored the promise as the state's data, and an `f.refuse` inside it counted as accepted. A state that declares its data or a schema still takes whatever type it declares.

- [#20](https://github.com/understudy-build/fsm/pull/20) [`7a0046f`](https://github.com/understudy-build/fsm/commit/7a0046f620f38c96f0259b93e67a4f3a8c70e69d) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Keep children alive while a `run: "observed"` parent is paused. A child's `onUnsubscribe: "finish"` task now completes instead of being aborted and sent again on resume, and finished tasks stay finished.

  `actor.children.x` and handles you already hold stay valid across a pause. Code that read an `undefined` child as "paused", or that expected a new handle after resubscribing, needs to change.

- [#25](https://github.com/understudy-build/fsm/pull/25) [`a392b60`](https://github.com/understudy-build/fsm/commit/a392b60fd9b35ce24536833c71cc85154b873727) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Infer more mapper and selector parameters, so that fewer states need `f.data<T>`:

  - `f.to` and `f.stay` inside `f.run` know the result of an inline service. `match` also accepts an inline service.
  - Mappers, timers and rules in a state without a declaration read the data that work supplies to it.
  - `{ state, data }` types the first state, its mappers, and the tasks in it.
  - An inline selector for a keyed `watch` or `child(...).each` reads the state's data. The routes of `batch` no longer need a callback.

  Two tables change:

  - Starting data given to a state that nothing else supplies now types that state. It was an error before. Declare the state with `f.discard` to keep it empty.
  - A mapper with an annotated parameter in an undeclared state must accept all the data that reaches the state. Some mismatches compiled before when another mapper supplied the rest.

- [#6](https://github.com/understudy-build/fsm/pull/6) [`457e1d1`](https://github.com/understudy-build/fsm/commit/457e1d1506ced77b60cca80210121d38a09326bc) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Continue running work after a restart. `persist.tree` now saves the tasks and timers of the current visit, so `f.actor(machine, { restore })` picks up where the last process stopped:

  - `f.after` and `debounce` fire at their original time, counting the time while nothing ran. They used to start over.
  - A task that had not replied runs again with the same `runId`, a new field of the task's second argument that works as an idempotency key.
  - A task that replied and a timer that fired stay finished for the rest of the visit.

  Older saves still load and start their work from the beginning. A `migrate` schema for a tree now receives a `work` field, and `regions` with the work of its regions.

  `explore` goes on from each situation once, so searches that ran into a limit can finish as `"checked"` with far fewer `schedules`. `maxSchedules` covers all that it tries, and a broken rule still comes with a shortest way to break it. A rule that reads `steps`, `outputs` or an operation `id` still searches every history.

  A `view.send` call takes about 40% less time than before, and a pure `next` step about 30% less. Bundles with an actor grow by less than 0.1 kB gzipped, and those with tasks or timers by 0.4 to 0.7 kB. `waitFor` also accepts a send that a Vue `ref` holds.

  If a guard stops the actor during its own send, the tasks of that send now settle as `"stale"`, like the send itself.

  `reproduce` replays a `deadline` at its original time. A recording has a new field `since`, and `sim.now` starts there and no longer at zero.

  An attached store saves a child's step that starts a child of its own. It used to miss that step.

- [#20](https://github.com/understudy-build/fsm/pull/20) [`7a0046f`](https://github.com/understudy-build/fsm/commit/7a0046f620f38c96f0259b93e67a4f3a8c70e69d) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Stop a sync `persister.bind(key)` from overwriting an entry that it cannot read, such as one from a newer version of the app. The component still starts fresh. `onError` receives `{ status: "unreadable", key, loaded }` on mount and for each state that is not saved, and saving starts again after `store.remove(key)`.

  `store.remove(key)` returns `storageError` when the storage has no `removeItem`, instead of `ok`.

  An exhaustive `switch` over `PersistFailure` needs a case for `unreadable`.

### Patch Changes

- [#23](https://github.com/understudy-build/fsm/pull/23) [`e3a858f`](https://github.com/understudy-build/fsm/commit/e3a858fb08ea2064671429f4875aa691ead12492) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Make a step cheaper while tasks, timers or watches run. A step that keeps a run no longer rebuilds the record of it, and a keyed `watch` or child collects its keys once instead of twice. With three timers running, a step takes about 25% less time.

- [#7](https://github.com/understudy-build/fsm/pull/7) [`16f8b13`](https://github.com/understudy-build/fsm/commit/16f8b13f19bc7f3f7252c98fab93e279169a3918) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Correct the bundle sizes that the design guide lists for `activities`, `batch`, `verify`, `inspect` and `visual`.

- [#20](https://github.com/understudy-build/fsm/pull/20) [`7a0046f`](https://github.com/understudy-build/fsm/commit/7a0046f620f38c96f0259b93e67a4f3a8c70e69d) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - - The visual panel no longer fails on a step from before a machine ran its regions.
  - Run the editor with `npx -p @understudy-build/fsm fsm-visual`, so that `npx` never fetches another package.

- [#14](https://github.com/understudy-build/fsm/pull/14) [`e47a8a9`](https://github.com/understudy-build/fsm/commit/e47a8a9734f54cd0fa60c5584d4e0a682d3acc32) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Remove the empty imports of `edge.js` and `child.js` that type-only imports left in the published modules.

- [#20](https://github.com/understudy-build/fsm/pull/20) [`7a0046f`](https://github.com/understudy-build/fsm/commit/7a0046f620f38c96f0259b93e67a4f3a8c70e69d) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - A persister no longer loses what happens to the children of a child:

  - It reports a tree that it cannot save because a parent threw on the result of a child, at any depth and also when the actor pauses. Its `onError` heard nothing before.
  - It saves a tree once the children of a child have started, or once their parent refused a result, without waiting for the next event.
  - It saves the last tree, or reports the one that it cannot save, when a step limit or a throwing `send` cuts a run short.

- [#24](https://github.com/understudy-build/fsm/pull/24) [`c428bf4`](https://github.com/understudy-build/fsm/commit/c428bf4695551e4e9be83c38ff9a2e5dba42bbc6) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Send faster. A send to an actor takes about 40% less time. With 100 regions, a send that moves one of them takes 5 µs instead of 24 µs. With 1,000 keyed children or watches, a step that keeps the keys takes 12 to 18 µs instead of 60 to 120 µs, and `view.children` keeps the same collection. When 4,000 timers are overdue together, as after a restart, they fire in 35 ms instead of 139 ms.

- [#15](https://github.com/understudy-build/fsm/pull/15) [`12bb845`](https://github.com/understudy-build/fsm/commit/12bb845544a1ce29f66d712d53a1aa7e5ad21f18) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Explain why React starts a machine again when hot reload applies an edit to its component.

- [#10](https://github.com/understudy-build/fsm/pull/10) [`80a9172`](https://github.com/understudy-build/fsm/commit/80a9172bbe0bf81204c199b4c7665caf3fd09363) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Correct the work guide: a parent that pauses or leaves its state resolves the tasks of its children with `stopped`. Describe the generated work and fault tests in the development guide.

- [#19](https://github.com/understudy-build/fsm/pull/19) [`3ad4191`](https://github.com/understudy-build/fsm/commit/3ad41914ec5209356d93a18090875c4515c4cf15) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Correct the sizes of the growth benchmark in the development guide.

- [#18](https://github.com/understudy-build/fsm/pull/18) [`e5ddc32`](https://github.com/understudy-build/fsm/commit/e5ddc32059ce7aeaefbb0825cd8b54349cf8d989) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Describe the hard problems, and their section in the pull request report, in the development guide.

- [#11](https://github.com/understudy-build/fsm/pull/11) [`0f497c6`](https://github.com/understudy-build/fsm/commit/0f497c6cda1761c9de15ab7c2c70c7563cacc83f) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Describe the Firefox, WebKit and leak tests in the development guide.

- [#22](https://github.com/understudy-build/fsm/pull/22) [`fef37c5`](https://github.com/understudy-build/fsm/commit/fef37c516280d9b0523e3d6b97d6d15d9b2e830c) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Make each actor lighter. In production an idle actor keeps about 1.6 kB in memory instead of 4.8 kB, one of many children 2.9 kB instead of 6.5 kB, and a parent with 8 regions 30 kB instead of 49 kB. Starting and stopping an actor takes about a sixth of the time.

  A bundle with an actor grows by about 150 bytes gzipped.

- [#27](https://github.com/understudy-build/fsm/pull/27) [`4371b24`](https://github.com/understudy-build/fsm/commit/4371b246e047aeaa2865aca2c27d07a69cdb30c8) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Make TypeScript check lists of children faster. The first `[...actor.children.rows].map(...)` or `[...view.children.rows].map(...)` in a program no longer compares every send of the machine with itself, which took about 165,000 and 130,000 type instantiations in a small example.

- [#16](https://github.com/understudy-build/fsm/pull/16) [`90a2c4f`](https://github.com/understudy-build/fsm/commit/90a2c4f43a46bd4b53de54680b0f237cda22b75f) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Describe the memory benchmark in the development guide.

- [#8](https://github.com/understudy-build/fsm/pull/8) [`723067e`](https://github.com/understudy-build/fsm/commit/723067e13e312134475b5553746b123a06564d96) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Describe the network, property, React 19, React Compiler and browser tests in the development guide.

- [#20](https://github.com/understudy-build/fsm/pull/20) [`7a0046f`](https://github.com/understudy-build/fsm/commit/7a0046f620f38c96f0259b93e67a4f3a8c70e69d) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - A persister's `onError` that throws no longer stops subscribers and outputs from hearing the commit, and `flush()` no longer rejects with that error. The error is rethrown in a microtask, and `attach` returns its handle even when the first save fails.

- [#20](https://github.com/understudy-build/fsm/pull/20) [`7a0046f`](https://github.com/understudy-build/fsm/commit/7a0046f620f38c96f0259b93e67a4f3a8c70e69d) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Fix lost and misplaced writes:

  - `asyncPersister` runs the changes to one key in order, so an older write cannot restore a removed entry or replace newer data. `throttleMs` now spaces out every write, and `binding.stop()` no longer drops a write that waits.
  - A tree persister reports to `onError` each commit it cannot save because a child failed, instead of silently saving nothing.

- [#24](https://github.com/understudy-build/fsm/pull/24) [`c428bf4`](https://github.com/understudy-build/fsm/commit/c428bf4695551e4e9be83c38ff9a2e5dba42bbc6) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Release the earlier snapshots of a region. Each step of a region kept the snapshot before it in memory, so an actor with regions grew by about 200 bytes per step for as long as it lived.

- [#26](https://github.com/understudy-build/fsm/pull/26) [`c7f5d2d`](https://github.com/understudy-build/fsm/commit/c7f5d2daf36d30c6e7314f2948682bc9b7bdfcf0) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Describe in the development guide what has to pass before a merge and a release.

- [#20](https://github.com/understudy-build/fsm/pull/20) [`7a0046f`](https://github.com/understudy-build/fsm/commit/7a0046f620f38c96f0259b93e67a4f3a8c70e69d) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Follow errors through `record` and `reproduce`:

  - A production recording holds what threw, as a development one does. `reproduce` then notices that a machine no longer throws on an event, which it skipped before.
  - The simulation that `reproduce` returns throws what its machine throws.
  - A guard that threw when a subscriber came, and a mapper that threw `undefined`, are no longer reported as differences.
  - A recording that starts while the actor is paused runs again with the children that the actor kept.
  - Children with the keys `1`, `"1"` and `1n` are told apart.
  - Two guards that throw the same error object count as two throws.
  - A child that starts after a restored one of the same name starts with its own data.
  - One throw in a timer, a task, a child or a queued event is one entry. The same error thrown again later is another.
  - A step limit that a paused actor hits is recorded.
  - A production recording that begins inside a listener, or while a paused actor is in a state that it entered during the pause, runs again without a difference.
  - Recording a child in production no longer hides its cleanup errors from a recording of its parent.
  - `reproduce` refuses a recording with malformed fields, such as a path that is not a list.
  - A production recording that was stopped leaves memory, even when its actor or a closed child lives on. Stopping it does not end another recording of the same actor.

- [#20](https://github.com/understudy-build/fsm/pull/20) [`7a0046f`](https://github.com/understudy-build/fsm/commit/7a0046f620f38c96f0259b93e67a4f3a8c70e69d) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - `reproduce` no longer reports a difference for a machine that did not change when the first subscriber came late or never came, or when a parent's mapper threw on the result of a child. A recording says in `subscribed` whether the actor had a subscriber when it began, and in `actors` which children were alive and whether the work of each had begun. Its time counts from the first subscriber. A recording made in production also tells when its actor resumed after a pause.

- [#12](https://github.com/understudy-build/fsm/pull/12) [`cbb1066`](https://github.com/understudy-build/fsm/commit/cbb1066bd6d49cc3bb3b00d287f2d7d4fd64dcc6) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Start keyed children in time proportional to their number, and send to one of them in constant time. Starting and stopping 1,024 children takes 4 ms instead of 28 ms. In Svelte, a selection from `useActor` updates its readers only when the selected value changes.

- [#20](https://github.com/understudy-build/fsm/pull/20) [`7a0046f`](https://github.com/understudy-build/fsm/commit/7a0046f620f38c96f0259b93e67a4f3a8c70e69d) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - `explain(app, event)` asks the scheduler what an event would start and stop. It no longer predicts that a finished child of a list restarts, that a task keeps running when its `key` returns a new array, or that a region inside a region does nothing. A child that finished is no longer listed as stopped by a later step.

- [#13](https://github.com/understudy-build/fsm/pull/13) [`b8bc08e`](https://github.com/understudy-build/fsm/commit/b8bc08e414e8abb1ba4171e9e88d57f671b3a343) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Describe the scheduler model and `test:model` in the development guide.

- [#20](https://github.com/understudy-build/fsm/pull/20) [`7a0046f`](https://github.com/understudy-build/fsm/commit/7a0046f620f38c96f0259b93e67a4f3a8c70e69d) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Settle waits and report errors that got lost:

  - `waitFor` resolves when a region pauses, hits the step limit, or stops during the cleanup of a commit.
  - A `FeedbackLoop` caused by a timer or a watch goes to `onError`.
  - A stale send to a region returns its task promises.

- [#20](https://github.com/understudy-build/fsm/pull/20) [`7a0046f`](https://github.com/understudy-build/fsm/commit/7a0046f620f38c96f0259b93e67a4f3a8c70e69d) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Vue: a composable shared through `effectScope` stays live when the component that ran it first unmounts, and a scope that stops before mount starts nothing.

- [#4](https://github.com/understudy-build/fsm/pull/4) [`8d2b5b6`](https://github.com/understudy-build/fsm/commit/8d2b5b673c716e349874d558d1e9aca4327eedf1) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Keep keyed children in the parent's selection order during simulation, replay and exploration. Release discarded batch simulations and fix `explain` for unopened parallel regions and child starts and stops.

- [#20](https://github.com/understudy-build/fsm/pull/20) [`7a0046f`](https://github.com/understudy-build/fsm/commit/7a0046f620f38c96f0259b93e67a4f3a8c70e69d) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - A task override left `undefined`, such as an optional React prop, runs the service from `f.run` instead of throwing `Missing task`. In React, an override can come and go between renders: each run of the task uses the latest one. A task spec accepts `done`, `match` or `each` set to `undefined` as if the key were absent.

- [#29](https://github.com/understudy-build/fsm/pull/29) [`772c01d`](https://github.com/understudy-build/fsm/commit/772c01df9fb00d273f2538b19bb57bce0a29ddad) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Describe `test:mutate`, the random restarts and the models of timers and children in the development guide.

- [#17](https://github.com/understudy-build/fsm/pull/17) [`1be05b1`](https://github.com/understudy-build/fsm/commit/1be05b1cf423ea2be8910341b07a62a99359df44) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Describe how the generated tests vary their commands in the development guide.

- [#20](https://github.com/understudy-build/fsm/pull/20) [`7a0046f`](https://github.com/understudy-build/fsm/commit/7a0046f620f38c96f0259b93e67a4f3a8c70e69d) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Stop the visual editor from damaging source files. Removing a state below a block comment no longer deletes its neighbor. Saving no longer overwrites a file that changed on disk, replaces the file in one step, and refuses files that are not UTF-8.

## 0.1.2

### Patch Changes

- [`e837a12`](https://github.com/understudy-build/fsm/commit/e837a12e1183cd9342e793a0b9c3e2a8c118cdd6) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Ship copyable examples with the package and organize the guides around common workflows, error handling, and debugging.

## 0.1.1

### Patch Changes

- [#1](https://github.com/understudy-build/fsm/pull/1) [`c609f20`](https://github.com/understudy-build/fsm/commit/c609f20a703d9a875d5cbfb83932ca137a0e820e) Thanks [@nicolastoulemont](https://github.com/nicolastoulemont)! - Fix fsm-visual TypeScript 5 and 6 language service host on case-sensitive filesystems.
