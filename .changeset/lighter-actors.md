---
"@understudy-build/fsm": patch
---

Make each actor lighter. In production an idle actor keeps about 1.6 kB in memory instead of 4.8 kB, one of many children 2.9 kB instead of 6.5 kB, and a parent with 8 regions 30 kB instead of 49 kB. Starting and stopping an actor takes about a sixth of the time.

A bundle with an actor grows by about 150 bytes gzipped.
