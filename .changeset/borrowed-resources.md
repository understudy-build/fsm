---
"@understudy-build/fsm": minor
---

Import `* as r` from `@understudy-build/fsm/resources` to declare work on an externally owned socket or player.
Name it with `r.resource`, then use `r.watch(link)`, `r.run(link)` or `r.call(link)` in the machine. Supply `r.slot()` through the
actor's `resources` option and use `slot.attach(value)` to replace the current resource. A watch
follows replacements, a run waits for availability, and a call starts once when a transition
returns `f.start("play", data)` or `f.start({ write: text }, data)`.

For a call that needs no resource, import `call` from `@understudy-build/fsm/activities`.

Use `match` from `@understudy-build/fsm/workflow` to decide once and route by the result's `kind`.
You can also use `match(value, cases)` to handle a tagged value immediately.

**Breaking change**. Rename imports of `resource` from `@understudy-build/fsm/activities` to `acquire`
for work that must release a receipt.
