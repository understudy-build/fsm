---
"@understudy-build/fsm": minor
---

Use `f.select(view, target)` to read a view only when it matches a state, nested prefix
or group. A missing child or a different state returns `undefined`. For example,
`f.select(view.children.draft, "saving")?.data.queued` reads a queued edit during a save.
