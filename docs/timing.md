# Timers and auto-save

Use `f.after` for a delay from state entry. For a fixed expiry time or a quiet period after the last edit, [choose a timer by its reset behavior](#absolute-deadlines-and-debounce).

## Auto-save while the user keeps typing

Re-entering `editing` resets the debounce timer. In `saving`, `f.stay` keeps the active write alive and retains only the latest queued text. The write reads `input: "current"`, which queued edits leave unchanged.

```mermaid
sequenceDiagram
  participant Editor
  participant Drafts as Draft actor
  participant Server
  Editor->>Drafts: edit A
  Note over Drafts: 1.5s quiet
  Drafts->>Server: PUT A
  Editor->>Drafts: edit B, then C (stay)
  alt A saved
    Server-->>Drafts: 200 OK
    Drafts->>Server: PUT C
  else A failed
    Server-->>Drafts: 503 Unavailable
    Drafts-->>Editor: failed (draft C)
    Editor->>Drafts: retry
    Drafts->>Server: PUT C
  end
```

Save both modules together as `auto-save.ts` and `auto-save-http.ts` (`pnpm add valibot`).

```ts
// auto-save.ts
import * as v from "valibot"
import * as f from "@local/fsm"

const fields = v.object({ draft: v.string() })
const draft = f.schema(fields)
const saving = f.schema(v.object({ current: v.string(), queued: v.exactOptional(v.string()) }))
const save = draft.to("saving", ({ draft }) => ({ current: draft }))

export const drafts = f.machine("idle", {
  idle: { edit: "editing" },
  editing: draft({ edit: "editing", debounce: f.after(1_500, save) }),
  saving: saving({
    edit: f.stay(({ current }, { draft }: v.InferInput<typeof fields>) => ({ current, queued: draft })),
    save: f.task({
      input: "current",
      onUnsubscribe: "finish",
      done: [
        f.to("saving", ({ queued }) => (queued === undefined ? f.skip : { current: queued })),
        "idle",
      ],
      fail: f.to("failed", ({ current, queued }) => ({ draft: queued ?? current })),
    }),
  }),
  failed: draft({ edit: "editing", retry: save }),
})
```

- Annotating the `f.stay` event parameter with `v.InferInput<typeof fields>` keeps `edit`'s input type aligned with `idle` and `editing`.
- In ordered branch arrays, only `f.skip` advances to the next branch (refusals stop evaluation), and the final branch must decide. Test `queued === undefined` so an empty string `""` still saves.

```ts
// auto-save-http.ts
import type * as f from "@local/fsm"
import type { drafts } from "./auto-save.js"

export function draftWork(id: string): f.TasksOf<typeof drafts> {
  return {
    async save(draft, { signal }) {
      const response = await fetch(`/api/documents/${encodeURIComponent(id)}/draft`, {
        method: "PUT",
        body: draft,
        signal,
      })
      if (!response.ok) throw new Error(`Save failed (HTTP ${response.status})`)
    },
  }
}
```

`fetch` resolves on HTTP errors; throw on `!response.ok` so the task takes its `fail` branch. Run `pnpm run demo` and open `artifacts/autosave.html` to test retries, delays, and cancellation offline.

## Absolute deadlines and debounce

| Timer                  | Fires                                | Resets on `f.stay` when                                                   |
| ---------------------- | ------------------------------------ | ------------------------------------------------------------------------- |
| `f.after(ms, next)`    | After a delay from entry             | When `key` changes or `when` toggles (`f.after(ms, { when, key, next })`) |
| `f.deadline(at, next)` | At timestamp returned by `at(state)` | Returned timestamp changes                                                |
| `f.debounce(ms, next)` | After a quiet period                 | Any accepted public input, even with equal fields                         |

```ts
import * as f from "@local/fsm"
import * as check from "@local/fsm/verify"

const quote = f.machine("idle", {
  idle: { open: "editing" },
  editing: f.state<{ expires: number; text: string }>()({
    edit: f.stay(({ expires }, { text }: { text: string }) => ({ expires, text })),
    expire: f.deadline(({ expires }) => expires, "closed"),
    submit: f.debounce(300, "sent"),
  }),
  closed: {},
  sent: {},
})
const page = check.simulate(quote)
page.send({ _tag: "open", expires: 400, text: "A" })
page.advance(250)
page.send({ _tag: "edit", text: "A" })
page.advance(150)
console.log(page.get()._tag) // closed
```

- Delays and timestamps must be finite, nonnegative milliseconds. Actors read `Date.now()` (override via a custom `clock`); `simulate` starts at `0`.
- Work keys validate before commit: an invalid deadline (`RangeError`) or duplicate batch ID (`TypeError`) leaves active work intact.
- Overdue deadlines fire on the next clock turn (`advance(0)`). Private replies do not reset a debounce. Resuming from pause restarts relative timers with their full delay and recalculates remaining time for absolute deadlines.
