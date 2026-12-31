---
"@understudy-build/fsm": minor
---

**Breaking change**. Import core operations and types from `@understudy-build/fsm`. The
`/activities`, `/compose`, `/workflow`, `/resources`, `/persist`, `/verify` and `/inspect`
entry points are gone. Use `import * as f from "@understudy-build/fsm"` and access
operations such as `f.watch` and `f.verify` directly. Framework and visual editor imports stay the same.

Pass a resource to `f.call`, `f.run` or `f.watch` to borrow it. For example,
`f.run(video)(play, options)` waits for the video before calling `play`.
Ordinary operations such as `f.run(fetchPost, options)` omit the borrowing runtime.

Bundles that use timers, calls or watches without tasks now omit the code that reserves
task promises for a send.
