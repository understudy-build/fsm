---
"@understudy-build/fsm": patch
---

`reproduce` no longer reports a difference for a machine that did not change when the first subscriber came late or never came, or when a parent's mapper threw on the result of a child. A recording says in `subscribed` whether the actor had a subscriber when it began, and in `actors` which children were alive and whether the work of each had begun. Its time counts from the first subscriber. A recording made in production also tells when its actor resumed after a pause.
