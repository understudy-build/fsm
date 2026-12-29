---
"@understudy-build/fsm": patch
---

A task override left `undefined`, such as an optional React prop, runs the service from `f.run` instead of throwing `Missing task`. A task spec accepts `done`, `match` or `each` set to `undefined` as if the key were absent.
