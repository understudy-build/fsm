---
"@understudy-build/fsm": patch
---

Fix lost and misplaced writes:

- `asyncPersister` runs the changes to one key in order, so an older write cannot restore a removed entry or replace newer data. `throttleMs` now spaces out every write, and `binding.stop()` no longer drops a write that waits.
- A tree persister reports to `onError` each commit it cannot save because a child failed, instead of silently saving nothing.
