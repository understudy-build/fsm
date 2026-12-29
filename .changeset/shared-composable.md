---
"@understudy-build/fsm": patch
---

Vue: a composable shared through `effectScope` stays live when the component that ran it first unmounts, and a scope that stops before mount starts nothing.
