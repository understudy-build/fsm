---
"@understudy-build/fsm": patch
---

Say in the timer guide what each timer does when a paused `run: "observed"` actor resumes. `f.after` and `f.debounce` start their full delay again, and `f.deadline` keeps its timestamp.
