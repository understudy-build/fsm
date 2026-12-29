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
- A production recording that was stopped leaves memory, even when its actor or a closed child lives on. Stopping it does not end another recording of the same actor.
