---
"@understudy-build/fsm": patch
---

Release the earlier snapshots of a region. Each step of a region kept the snapshot before it in memory, so an actor with regions grew by about 200 bytes per step for as long as it lived.
