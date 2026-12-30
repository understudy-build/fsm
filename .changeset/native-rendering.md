---
"@understudy-build/fsm": minor
---

Render TSX with `@understudy-build/fsm/dom` and the `fsm()` plugin from `@understudy-build/fsm/vite`.
The plugin checks state coverage and compiles reactive bindings. Components can own an actor,
borrow an existing session or observe shared data with the optional `@understudy-build/fsm/query` adapter.

Use a local function or a `const` arrow for a reactive event handler. The compiler flags
changing values captured by a native ref when it can follow them within the file. Call
`afterCommit()` during setup to schedule focus or other DOM work after a handler's updates.

Trace native updates to their TSX expressions and resource owners with `@understudy-build/fsm/dom/inspect`
during development. Check accessible controls against simulated service replies with
`@understudy-build/fsm/check` and the optional `@testing-library/dom` peer.
