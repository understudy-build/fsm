---
"@understudy-build/fsm": minor
---

Infer more mapper and selector parameters, so that fewer states need `f.data<T>`:

- `f.to` and `f.stay` inside `f.run` know the result of an inline service. `match` also accepts an inline service.
- Mappers, timers and rules in a state without a declaration read the data that work supplies to it.
- `{ state, data }` types the first state, its mappers, and the tasks in it.
- An inline selector for a keyed `watch` or `child(...).each` reads the state's data. The routes of `batch` no longer need a callback.

Two tables change:

- Starting data given to a state that nothing else supplies now types that state. It was an error before. Declare the state with `f.discard` to keep it empty.
- A mapper with an annotated parameter in an undeclared state must accept all the data that reaches the state. Some mismatches compiled before when another mapper supplied the rest.
