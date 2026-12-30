---
"@understudy-build/fsm": patch
---

Make TypeScript check lists of children faster. The first `[...actor.children.rows].map(...)` or `[...view.children.rows].map(...)` in a program no longer compares every send of the machine with itself, which took about 165,000 and 130,000 type instantiations in a small example.
