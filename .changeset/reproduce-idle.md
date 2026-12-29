---
"@understudy-build/fsm": patch
---

`reproduce` no longer reports a difference for a machine that did not change when the first subscriber came late or never came, or when a parent's mapper threw on the result of a child. A recording has an `idle` field that says whether the actor started without a subscriber, and its time counts from the first one. A recording made in production also tells when its actor resumed after a pause.
