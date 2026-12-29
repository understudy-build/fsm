---
"@understudy-build/fsm": patch
---

Follow errors through `record` and `reproduce`:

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
