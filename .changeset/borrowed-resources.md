---
"@understudy-build/fsm": minor
---

Declare work on an externally owned socket, player or DOM node with `f.resource`. Supply it through
`resources` using `f.slot().attach(value)` or a native `element()` ref. A watch follows replacements,
a run waits for availability, and a call starts once when a transition returns `f.start("focus", data)` or `f.start({ write: text }, data)`.

Use `match` from `@understudy-build/fsm/workflow` to decide once and route by the result's `kind`.
You can also use `match(value, cases)` to handle a tagged value immediately.

**Breaking change**. Rename imports of `resource` from `@understudy-build/fsm/activities` to `acquire`
for work that must release a receipt.
