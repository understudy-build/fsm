---
"@understudy-build/fsm": patch
---

A persister's `onError` that throws no longer stops subscribers and outputs from hearing the commit, and `flush()` no longer rejects with that error. The error is rethrown in a microtask, and `attach` returns its handle even when the first save fails.
