# Timers and auto-save

A timer belongs to its state: it starts on entry and is cancelled on exit.

```ts
import * as f from "@local/fsm"
import { virtualClock } from "@local/fsm/verify"

const toast = f.machine("hidden", {
  hidden: { show: "visible" },
  visible: f.state<string>()({
    show: f.to("visible"),
    close: "hidden",
    hide: f.after(3_000, "hidden"),
  }),
})

const clock = virtualClock() // omit in an app
const app = f.actor(toast, { clock })
app.view.send.show("Draft saved")
clock.advance(2_000)
app.view.send.show("Link copied") // enters visible again, for the full 3 seconds
clock.advance(2_000)
console.log(app.get()) // { state: "visible", data: "Link copied" }
clock.advance(1_000)
console.log(app.get()) // { state: "hidden" }
app.stop()
```

For a fixed expiry time or a quiet period after the last edit, [choose a timer by its reset behavior](#absolute-deadlines-and-debounce).

## Auto-save while the user keeps typing

Each edit [re-enters](api.md#re-enter-or-stay) `editing`, which restarts the quiet period. During a write, edits stay in `saving` and keep only the latest text in `queued`. The write restarts only when `current` changes, so a queued edit never interrupts it.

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
const save = f.to("saving", ({ draft }: v.InferOutput<typeof fields>) => ({ current: draft }))

export const drafts = f.machine("idle", {
  idle: { edit: "editing" },
  editing: draft({ edit: f.to("editing"), debounce: f.after(1_500, save) }),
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

The save finishes with a [list of branches](api.md#try-branches-in-order). The test is `queued === undefined` so that clearing the text still saves.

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

`fetch` resolves on HTTP errors, so the service throws to take the `fail` route. In this repository, `pnpm run demo` writes `artifacts/autosave.html`, an offline page for trying retries, delays and cancellation.

## Absolute deadlines and debounce

| Timer                | Fires                                    | Resets on `f.stay` when                                                                   |
| -------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| `f.after(ms, next)`  | After a delay from entry                 | Never, unless you pass `f.after(ms, { key, when, next })` and `key` or `when` changes     |
| `deadline(at, next)` | At the timestamp that `at(data)` returns | The timestamp changes                                                                     |
| `debounce(ms, next)` | After a quiet period                     | Any accepted event arrives, even one that changes nothing. Replies from work do not count |

Import `deadline` and `debounce` from `@local/fsm/activities`. Here the quote expires at a fixed time even though each edit postpones the submit.

```ts
import * as f from "@local/fsm"
import { deadline, debounce } from "@local/fsm/activities"
import * as check from "@local/fsm/verify"

const quote = f.machine("idle", {
  idle: { open: "editing" },
  editing: f.state<{ expires: number; text: string }>()({
    edit: f.stay(({ expires }, { text }: { text: string }) => ({ expires, text })),
    expire: deadline(({ expires }) => expires, "closed"),
    submit: debounce(300, "sent"),
  }),
  closed: {},
  sent: {},
})
const page = check.simulate(quote)
page.send("open", { expires: 400, text: "A" })
page.advance(250)
page.send("edit", { text: "A" })
page.advance(150)
console.log(page.get().state) // closed
```

- Delays and timestamps are finite, nonnegative milliseconds. Actors read `Date.now()` unless you pass a `clock`. `simulate` starts at `0`.
- An invalid deadline throws `RangeError` before the transition commits, so the current timers keep running.
- An overdue deadline fires on the next clock turn. With `virtualClock`, call `advance(0)`.
- When a `run: "observed"` actor resumes, `after` and `debounce` restart with their full delay and a deadline keeps its timestamp.
