---
"@understudy-build/fsm": minor
---

Continue running work after a restart. `persist.tree` now saves the tasks and timers of the current visit, so `f.actor(machine, { restore })` picks up where the last process stopped:

- `f.after` and `debounce` fire at their original time, counting the time while nothing ran. They used to start over.
- A task that had not replied runs again with the same `runId`, a new field of the task's second argument that works as an idempotency key.
- A task that replied and a timer that fired stay finished for the rest of the visit.

Older saves still load and start their work from the beginning. A `migrate` schema for a tree now receives a `work` field, and `regions` with the work of its regions.

`explore` goes on from each situation once, so searches that ran into a limit can finish as `"checked"` with far fewer `schedules`. `maxSchedules` covers all that it tries, and a broken rule still comes with a shortest way to break it. A rule that reads `steps`, `outputs` or an operation `id` still searches every history.

A `view.send` call takes about 40% less time than before, and a pure `next` step about 30% less. Bundles with an actor grow by less than 0.1 kB gzipped, and those with tasks or timers by 0.4 to 0.7 kB. `waitFor` also accepts a send that a Vue `ref` holds.

If a guard stops the actor during its own send, the tasks of that send now settle as `"stale"`, like the send itself.

`reproduce` replays a `deadline` at its original time. A recording has a new field `since`, and `sim.now` starts there and no longer at zero.

An attached store saves a child's step that starts a child of its own. It used to miss that step.
