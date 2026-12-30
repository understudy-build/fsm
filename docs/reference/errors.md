# Error handling

Start with the value the caller has. A send reports a decision immediately. A task reports what the service returned. The machine can reject that result even after the service succeeds.

## When a send does nothing

| Observation                | What to check                                                                                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `view.send.save` is absent | The current state has no public `save` handler. [Narrow the view](../api.md#narrow-a-live-view) or hide the control.                                      |
| `ignored`                  | The current state or active regions had no handler for the event. Preview it with [`explain(app, event, data)`](../inspection.md#ask-before-you-send).    |
| `refused`                  | Inspect `step.reason`. Handle a domain refusal in the UI or display the [schema issues](../persistence.md#display-a-field-error). The visit stays active. |
| `stale`                    | The visit ended or the actor stopped. Discard the late click. [Bind the next interaction to a fresh view](../api.md#reject-stale-clicks).                 |
| `queued`                   | A synchronous callback sent another event during delivery. [Follow its task or workflow](../work.md#choose-what-to-await) to see the eventual outcome.    |

To diagnose a real click, keep its original step and pass it to [`explain(step)`](../inspection.md#follow-one-send). Calling `send` again would trigger another event.

## When a task finishes

| What happened                                                 | What the caller receives  | What the actor does                                                                   |
| ------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------- |
| Service resolves to a variant handled by `match`              | `done` with the raw value | Takes the corresponding [`match` arm](../work.md#route-expected-failures-with-match). |
| Service throws or rejects                                     | `failed` with `error`     | Reports to `onError` if supplied, then takes the `fail` route.                        |
| Service succeeds but the destination schema rejects its value | `done` with the raw value | Keeps the current state and reports `f.ValidationError` to `onError` if supplied.     |
| Work loses its owner or its key changes                       | `cancelled`               | Aborts the task and ignores late replies.                                             |
| The actor stops during work                                   | `stopped`                 | Aborts outstanding work, including tasks marked `onUnsubscribe: "finish"`.            |
| A guard or branch prevents the task from starting             | `skipped`                 | Runs only the selected work.                                                          |

A refused, stale or ignored send also resolves its [task promises](../work.md#handle-interruptions) with that status. To route invalid server responses through `fail`, parse them inside the service and throw on invalid input. To display errors on a form, [parse on state entry](../persistence.md#validate-state-fields).

## Exceptions and recovery

- A mapper, validator or work selector that throws during a direct send throws to the caller before commit. The actor keeps the current visit.
- Unexpected exceptions in queued work, observers and output handlers go to `onError`. Without a handler, the actor rethrows in a microtask. A handled service rejection stays silent without `onError`.
- `f.FeedbackLoop` means the actor exceeded `maxSteps` (default `10_000`) in one synchronous chain. Check for a subscriber sending the event it observes.
- [`waitFor(step, states)`](../workflows.md#follow-a-payment-through-confirmation) returns tagged outcomes. Register it immediately on the original step. [`waitFor(actor, state)`](../workflows.md#observe-a-state-reached-elsewhere) can reject with `Stopped` or the abort reason.
- [Storage calls](../persistence.md#save-and-restore-a-snapshot) return failure statuses. Only `missing` means there is no entry. Preserve invalid or newer data until you can migrate it or the user requests a reset.

## TypeScript diagnostics

| Message or symptom                                                            | Fix                                                                                                                                                                      |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Type 'never' has no call signatures` on a valid send                         | Check that the narrowed state handles the event. If valid sends also fail, check [`strictNullChecks`](types.md#compiler-settings).                                       |
| `Cannot invoke an object which is possibly 'undefined'`                       | [Narrow the same view](../api.md#narrow-a-live-view) with `view.is("loading")` or `view.accepts("cancel")` before calling `view.send.cancel()`.                          |
| `Use f.data<T> without parentheses`                                           | Pass [`f.data<T>`](../work.md#give-an-inline-handler-its-data-type) as a value to `f.on` or `f.task`.                                                                    |
| `No event leads to 'imported'`                                                | Add the missing transition, remove the state or declare a legitimate [alternate start](../api.md#reach-every-state).                                                     |
| `Unknown destination 'zz' at b.load`                                          | Check the target against the state names. Use a [dotted path](../composition.md#nest-states-and-restore-history) to reach another group’s substate.                      |
| `Declare input or key at loading.lookup`                                      | Select [the input field or restart key](../work.md#choose-when-work-restarts) that identifies the work.                                                                  |
| `Property 'tasks' is missing`                                                 | [Supply the service](../work.md#read-a-task-outcome) in actor options or use `f.run` to bind a default.                                                                  |
| `Unknown field 'secret'`                                                      | [Map the payload](../api.md#choose-what-enters-state) to exactly the fields the destination stores.                                                                      |
| `Handle state 'failed' or add 'otherwise'`                                    | Add the missing [match arm](matching.md), or group the remaining cases with `otherwise`.                                                                                 |
| `Choose either 'initial' for a fresh start or 'restore' for a saved position` | Pass [`initial` for a snapshot](../persistence.md#save-and-restore-a-snapshot) or [`restore` for a tree](../persistence.md#save-a-child-tree-and-resume-a-partial-join). |
