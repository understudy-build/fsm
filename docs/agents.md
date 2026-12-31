# Using fsm in an application

Use the [examples](examples.md) shipped with the app’s installed version of `@understudy-build/fsm`. Import [all core operations](design.md#what-the-core-exports) with `import * as f from "@understudy-build/fsm"`. Only framework adapters and the visual editor have separate entry points. Check the app’s [TypeScript settings](reference/types.md#compiler-settings) if valid sends fail to compile.

## Change a machine

1. List which events each state handles, what data it needs and which work ends on exit. For a bug, save the failing event sequence before editing.
2. Start with plain rows. A direct transition takes its payload type from the destination. Use `f.on(f.data<T>, handlers)` when an inline mapper needs a type. Parse untrusted input with `f.schema` on entry.
3. Keep mappers pure. Return the complete next value, `f.skip` to try another branch or `f.refuse(reason)` to reject the event. Use `f.stay` to keep a visit and `f.to("sameState")` to start a new one.
4. Declare work on the state that owns it. `f.run` binds a service. `f.task` requires the caller to supply one. Pass the task’s `signal` to cancellable I/O. Task and timer replies are private.
5. Return [expected failures as tagged values](work.md#route-expected-failures-with-match) when each needs its own transition. Use `fail` for throws and rejected promises.
6. [Release watch handles in cleanup](activities.md#keep-live-handles-out-of-state). A pause can end the watch while the state visit continues.

## Send an event

- **UI control.** Capture one view. Narrow it with `view.is("loading")` to read its data and actions, or `view.accepts("cancel")` to check for a handler. Use [`f.select(view, "loading")`](api.md#select-a-view) to keep the narrowed view or get `undefined`. If a send is optional, handle the states where it is unavailable. Avoid forcing it with `!`.
- **Delayed callback.** Capture the action when rendering the control. Calling it after re-entry returns `stale`. Re-reading `actor.view` inside the callback could target a newer request.
- **External message.** Decode the message, then use `actor.attempt` to reach whichever state is active at delivery. Its result has no task promises.
- **Async result.** Keep the original step. `step.status` reports the immediate decision. [Choose what to await](work.md#choose-what-to-await) for task outcomes. Register [`waitFor(step, states)`](workflows.md#follow-a-payment-through-confirmation) before the first `await` and include failure, cancellation and timeout states.

## Check the change

Typecheck the app and replay the failing sequence. Choose the smallest test that exercises the changed behavior.

| Change                                                                                   | Evidence                                                                                                                                                           |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [State data or event types](reference/types.md)                                          | [Narrow a view](api.md#narrow-a-live-view). Check a legal send and a send that should fail to compile.                                                             |
| [Transition or refusal](api.md#test-transitions-without-an-actor)                        | Assert the next state and data, or the refusal reason and unchanged state. [Diagnose unexpected outcomes](reference/errors.md).                                    |
| [Cancellation](testing.md#reproduce-a-race)                                              | Simulate both reply orders. With a live actor, [check the old signal](testing.md#check-the-abort-signal) and confirm a late reply cannot overwrite the new result. |
| [Edits during work](work.md#choose-when-work-restarts)                                   | Test both an unchanged and a changed restart key. For [auto-save](timing.md#auto-save-while-the-user-keeps-typing), check the last draft wins.                     |
| [UI ownership](frameworks.md#choose-what-survives-unmount) or [children](composition.md) | Exercise the control, unmount or leave the parent state, then check which work survives.                                                                           |
| [Persistence](persistence.md#save-and-restore-a-snapshot)                                | Save, restore and send the next event. Check that failed reads preserve the stored value.                                                                          |
| [Verification](testing.md#verify-reachability-and-invariants)                            | Report samples and limits. Inspect `uncovered` even on `checked`. Treat `limited` as inconclusive.                                                                 |
