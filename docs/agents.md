# Using fsm in an application

Use the [examples](examples.md) and [guides](README.md) in `node_modules/@understudy-build/fsm/` for the installed version. Import the core with `import * as f from "@understudy-build/fsm"`. Import optional helpers from their [public subpaths](README.md#build), for example `import { waitFor } from "@understudy-build/fsm/workflow"`. The package uses ES modules and expects [strict TypeScript](../README.md#install).

The [machine](../README.md#how-it-works) defines legal transitions. An actor runs it. Each entry starts a visit, a view captures that visit’s actions, and a send returns a step.

## Change a machine

1. Identify the state that owns each value and each piece of work. Start with `f.machine(initial, states)` and plain rows. A direct target takes its payload from the destination. Use `f.on(f.data<T>, handlers)` when an inline mapper needs the type, and `f.schema` to parse external data on entry.
2. Keep mappers pure. Return the complete next value, `f.skip` to try the next branch, or `f.refuse(reason)` to reject the event. Use `f.stay` for the same visit and `f.to("sameState")` for a fresh visit. A stay can still restart work if its key changes.
3. Put async work on its owning state. `f.run` binds a service, `f.task` requires a caller to provide one. Pass the task’s `signal` to cancellable I/O. Task and timer replies are private.
4. Send UI events through the captured `view.send`. An old action should return `stale` after re-entry. Read a fresh view for the next interaction. Use `actor.attempt` for external messages that should reach whichever state is active.
5. Check the caller’s contract. `step.status` is immediate. `await step.tasks.save` resolves to a tagged outcome even on failure. For a final state across multiple steps, register [`waitFor(step, states)`](workflows.md#follow-a-payment-through-confirmation) **before the first await** and include failure and cancellation states.

## Look up the relevant rule

| When changing                            | Read                                                                                                                                                |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| An inferred payload or result type       | [Data sources](api.md#choose-what-enters-state) and [derived types](reference/types.md#derive-types-from-a-machine)                                 |
| A request that runs while the user edits | [Restart keys](work.md#choose-when-work-restarts) and [queued saves](timing.md#auto-save-while-the-user-keeps-typing)                               |
| A rejection or unexpected transition     | [Error channels and compiler diagnostics](reference/errors.md)                                                                                      |
| UI ownership, shared actors or unmounts  | [Frameworks](frameworks.md#choose-what-survives-unmount)                                                                                            |
| Work shared by states or child machines  | [Composition](composition.md)                                                                                                                       |
| Persisted data                           | [Restore failures](persistence.md#save-and-restore-a-snapshot) and [version migrations](persistence.md#migrate-versions-and-encode-non-json-values) |

## Check the change

Typecheck the app. For pure transitions, assert the result of [`machine.next` or `step`](api.md#test-transitions-without-an-actor). For races, [simulate both orders](testing.md#reproduce-a-race) and assert the resulting state and data. For UI behavior, interact with the mounted component. Treat a `limited` search as inconclusive. Use [`explain(actor, event, data)`](inspection.md#ask-before-you-send) to preview an event without firing it.
