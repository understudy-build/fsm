---
"@understudy-build/fsm": minor
---

Report an async mapper as a type error in inferred tables. Before, `f.to("full", async () => ...)` stored the promise as the state's data, and an `f.refuse` inside it counted as accepted. A state that declares its data or a schema still takes whatever type it declares.
