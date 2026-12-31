---
"@understudy-build/fsm": minor
---

**Breaking change**. Import core operations and types from `@understudy-build/fsm`. The
`/activities`, `/compose`, `/workflow`, `/resources`, `/persist`, `/verify` and `/inspect`
entry points are gone. Use `import * as f from "@understudy-build/fsm"` and access
operations such as `f.watch` and `f.verify` directly. Framework and visual editor imports stay the same.

For borrowed resources, use `f.resourceCall`, `f.resourceRun` and `f.resourceWatch`.

Bundles that use timers, calls or watches without tasks now omit the code that reserves
task promises for a send.
