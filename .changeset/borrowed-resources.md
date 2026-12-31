---
"@understudy-build/fsm": minor
---

Import `* as f` from `@understudy-build/fsm` to declare work on an externally owned socket or player.
Name it with `f.resource`, then use `f.resourceWatch(link)`, `f.resourceRun(link)` or `f.resourceCall(link)` in the machine. Supply `f.slot()` through the
actor's `resources` option and use `slot.attach(value)` to replace the current resource. A watch
follows replacements, a run waits for availability, and a call starts once when a transition
returns `f.start("play", data)` or `f.start({ write: text }, data)`.

For a call that needs no resource, use `f.call`.

Use `f.match` to decide once and route by the result's `kind`.
You can also use `f.match(value, cases)` to handle a tagged value immediately.

**Breaking change**. Replace the former activity helper `resource` with `f.acquire` for work that must release a receipt.
