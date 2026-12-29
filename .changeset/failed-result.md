---
"@understudy-build/fsm": patch
---

A persister no longer loses what happens to the children of a child:

- It reports a tree that it cannot save because a parent threw on the result of a child, at any depth and also when the actor pauses. Its `onError` heard nothing before.
- It saves a tree once the children of a child have started, or once their parent refused a result, without waiting for the next event.
- It saves the last tree, or reports the one that it cannot save, when a step limit or a throwing `send` cuts a run short.
