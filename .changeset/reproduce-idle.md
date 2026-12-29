---
"@understudy-build/fsm": patch
---

`reproduce` no longer reports a difference for a machine that did not change when the first subscriber came late or never came, or when a parent's mapper threw on the result of a child. A recording has a `phase` field that says whether the actor was `waiting` for its first subscriber, `starting`, `running` or `paused` when it began, and its time counts from the first subscriber. A recording made in production also tells when its actor resumed after a pause.
