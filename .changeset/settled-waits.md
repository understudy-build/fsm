---
"@understudy-build/fsm": patch
---

Settle waits and report errors that got lost:

- `waitFor` resolves when a region pauses, hits the step limit, or stops during the cleanup of a commit.
- A `FeedbackLoop` caused by a timer or a watch goes to `onError`.
- A stale send to a region returns its task promises.
