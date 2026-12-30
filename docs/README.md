# Guides and reference

[Run your first machine](../README.md#quick-start), [cancel a request](../README.md#async-tasks-and-cancellation) or [copy an example](examples.md). For changes to an existing app, see the [coding agent guide](agents.md).

## Learn

- [Read a machine](../README.md#how-it-works). Follow an event from a view to a step and see when a visit ends.
- [Narrow a view](api.md#narrow-a-live-view). Let TypeScript check which data and actions each state exposes. [Keep old callbacks from targeting new work](api.md#reject-stale-clicks).
- [Edit data and refuse events](api.md#edit-data-and-refuse-events). Decide what each state stores and which events it accepts.
- [Stay or re-enter](api.md#re-enter-or-stay). Choose when old actions go stale and [when work restarts](work.md#choose-when-work-restarts).
- [Step a machine without an actor](api.md#test-transitions-without-an-actor). Try a path without starting tasks or timers.

## Build

| I want to                                                                             | Start here                                                | Import from                        |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------- |
| Fetch data, cancel a request or [await several results](work.md#choose-what-to-await) | [Tasks](work.md)                                          | `@understudy-build/fsm`            |
| Validate a form and show a field error                                                | [Schemas](persistence.md#validate-state-fields)           | `@understudy-build/fsm`            |
| Render native TSX with Vite                                                           | [Native rendering](dom.md)                                | `@understudy-build/fsm/dom`        |
| Queue edits behind a save                                                             | [Timers and auto-save](timing.md)                         | `@understudy-build/fsm`            |
| Debounce, subscribe to a stream, run a batch or release a resource                    | [Activities](activities.md)                               | `@understudy-build/fsm/activities` |
| Follow a payment across states, skip a state or emit an output                        | [Workflows](workflows.md)                                 | `@understudy-build/fsm/workflow`   |
| Share work, restore history, wait for children or update regions together             | [Composition](composition.md)                             | `@understudy-build/fsm/compose`    |
| Save, restore or migrate a snapshot or child tree                                     | [Persistence](persistence.md#save-and-restore-a-snapshot) | `@understudy-build/fsm/persist`    |

## Integrate

- [React](frameworks.md#build-a-form-in-react), [Vue](frameworks.md#vue), [Svelte](frameworks.md#svelte) and [Solid](frameworks.md#solid). [Choose who owns the work](frameworks.md#choose-what-survives-unmount) when a screen unmounts.
- [Backend handlers](persistence.md#persist-to-a-database-on-the-backend). Decode an event and commit the next snapshot with its outputs in one transaction.
- [Coming from XState](from-xstate.md#quick-translation-map). Translate context, guards, invoked services and nested states.

## Test and debug

| Question                                              | Tool                                                                    | Import from                                                        |
| ----------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------ |
| What can this machine do? Why did a click do nothing? | [`explain`](inspection.md)                                              | `@understudy-build/fsm/inspect`                                    |
| Can I try a change on a copy or edit the source?      | [Visual inspector](visual.md)                                           | `@understudy-build/fsm/visual`                                     |
| Why did this DOM node change?                         | [Trace a DOM update](dom.md#trace-a-dom-update)                         | `@understudy-build/fsm/dom/inspect`                                |
| Does Retry start a new write?                         | [Check a control](dom.md#check-what-a-control-does)                     | `@understudy-build/fsm/check`                                      |
| Can I replay a bug report?                            | [`record` and `reproduce`](inspection.md#turn-a-bug-report-into-a-test) | `@understudy-build/fsm/inspect` and `@understudy-build/fsm/verify` |
| Can a late reply win? Can the workflow get stuck?     | [Simulation and verification](testing.md)                               | `@understudy-build/fsm/verify`                                     |

## Reference

- [Core API](api.md) · [actor lifetime](api.md#run-an-actor) · [actor options](api.md#actor-options) · [send statuses](api.md#diagnose-a-missing-update) · [task outcomes](work.md#handle-interruptions)
- [Type inference](reference/types.md) · [compiler settings](reference/types.md#compiler-settings) · [derived types](reference/types.md#derive-types-from-a-machine) · [explicit contracts](reference/types.md#use-existing-state-and-event-types) · [pattern matching](reference/matching.md)
- [Error handling](reference/errors.md) · [TypeScript diagnostics](reference/errors.md#typescript-diagnostics) · [storage errors](persistence.md#save-and-restore-a-snapshot)

## Understand the design

Read [why visits exist](design.md), [what happens during a commit](design.md#commit-and-delivery-order), [what verification proves](design.md#verification-and-simulation-limits) and [what each import costs](design.md#bundle-costs).

## Contribute

[Development and checks](development.md) covers the repository setup, tests, benchmarks and release changesets.
