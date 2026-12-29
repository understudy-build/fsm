---
"@understudy-build/fsm": patch
---

Send faster. A send to an actor takes about 40% less time. With 100 regions, a send that moves one of them takes 5 µs instead of 24 µs. With 1,000 keyed children or watches, a step that keeps the keys takes 12 to 18 µs instead of 60 to 120 µs, and `view.children` keeps the same collection. When 4,000 timers are overdue together, as after a restart, they fire in 35 ms instead of 139 ms.
