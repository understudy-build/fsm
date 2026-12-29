---
"@understudy-build/fsm": minor
---

Keep children alive while a `run: "observed"` parent is paused. A child's `onUnsubscribe: "finish"` task now completes instead of being aborted and sent again on resume, and finished tasks stay finished.

`actor.children.x` and handles you already hold stay valid across a pause. Code that read an `undefined` child as "paused", or that expected a new handle after resubscribing, needs to change.
