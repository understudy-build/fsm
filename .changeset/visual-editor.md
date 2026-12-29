---
"@understudy-build/fsm": patch
---

Stop the visual editor from damaging source files. Removing a state below a block comment no longer deletes its neighbor. Saving no longer overwrites a file that changed on disk, replaces the file in one step, and refuses files that are not UTF-8.
