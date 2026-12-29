---
"@understudy-build/fsm": minor
---

Stop a sync `persister.bind(key)` from overwriting an entry that it cannot read, such as one from a newer version of the app. The component still starts fresh. `onError` receives `{ status: "unreadable", key, loaded }` on mount and for each state that is not saved, and saving starts again after `store.remove(key)`.

`store.remove(key)` returns `storageError` when the storage has no `removeItem`, instead of `ok`.

An exhaustive `switch` over `PersistFailure` needs a case for `unreadable`.
