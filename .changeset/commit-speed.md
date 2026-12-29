---
"@understudy-build/fsm": patch
---

Make a step cheaper while tasks, timers or watches run. A step that keeps a run no longer rebuilds the record of it, and a keyed `watch` or child collects its keys once instead of twice. With three timers running, a step takes about 25% less time.
