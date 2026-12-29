---
"@understudy-build/fsm": patch
---

`explain(app, event)` asks the scheduler what an event would start and stop. It no longer predicts that a finished child of a list restarts, that a task keeps running when its `key` returns a new array, or that a region inside a region does nothing. A child that finished is no longer listed as stopped by a later step.
