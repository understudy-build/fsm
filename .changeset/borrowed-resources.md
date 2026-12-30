---
"@understudy-build/fsm": minor
---

Declare work on an externally owned socket or player with `f.resource`. Supply a slot through the
actor's `resources` option and use `slot.attach(value)` to replace the current resource. A watch
follows replacements, a run waits for availability, and a call starts once when a transition
returns `f.start("play", data)` or `f.start({ write: text }, data)`.

Use `match` from `@understudy-build/fsm/workflow` to decide once and route by the result's `kind`.
You can also use `match(value, cases)` to handle a tagged value immediately.

**Breaking change**. Rename imports of `resource` from `@understudy-build/fsm/activities` to `acquire`
for work that must release a receipt.
