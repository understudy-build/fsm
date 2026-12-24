# Timers and auto-save

`f.after(ms, next)` works like XState's `after`: it starts when its state is entered and cancels automatically on exit or re-entry.

```ts
import * as f from "@understudy-build/fsm"
import { virtualClock } from "@understudy-build/fsm/verify"

const toast = f.machine("hidden", {
  hidden: { show: "visible" },
  visible: f.on(f.data<string>, {
    show: f.to("visible"), // re-enters visible -> resets the 3s hide timer
    close: "hidden", // leaving visible cancels the timer automatically
    hide: f.after(3_000, "hidden"),
  }),
})

// virtualClock lets tests advance time synchronously; omit `clock` in real apps.
const clock = virtualClock()
const app = f.actor(toast, { clock })

app.view.send.show("Draft saved")
clock.advance(2_000)
app.view.send.show("Link copied") // restarts visible for a fresh 3 seconds
clock.advance(2_000)
console.log(app.get()) // { state: "visible", data: "Link copied" }

clock.advance(1_000)
console.log(app.get()) // { state: "hidden" }
app.stop()
```

A timer carries no payload. If the destination needs the current state's data, pass it explicitly with `f.after(3_000, f.to("next", data => data))`. The auto-save example below maps the draft into the shape that `saving` expects.

For an absolute expiry timestamp or a quiet-period debounce that does not require re-entering the state, see [`deadline` and `debounce`](#absolute-deadlines-and-debounce).

## Auto-save while the user keeps typing

This pattern solves the classic autosave race without manual flags or revision counters:

- While `editing`, each keystroke **re-enters** `editing` (`f.to("editing")`), restarting the 1.5s timer.
- While `saving`, keystrokes **stay** in `saving` (`f.stay(...)`), updating `queued` without aborting the in-flight `PUT` (because `save` only watches `input: "current"`).
- When `PUT` finishes, if `queued` has newer text, it re-enters `saving` with that latest text; otherwise it returns to `idle`.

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

Save both modules side by side as `auto-save.ts` and `auto-save-http.ts` (`pnpm add valibot`):

```ts
import * as f from "@understudy-build/fsm"
// auto-save.ts
import * as v from "valibot"

const fields = v.object({ draft: v.string() })
const draft = f.schema(fields)
const saving = f.schema(v.object({ current: v.string(), queued: v.exactOptional(v.string()) }))
const save = f.to("saving", ({ draft }: v.InferOutput<typeof fields>) => ({ current: draft }))

export const drafts = f.machine("idle", {
  idle: { edit: "editing" },
  editing: f.on(draft, {
    edit: f.to("editing"), // re-enters editing -> resets the 1.5s debounce timer
    debounce: f.after(1_500, save),
  }),
  saving: f.on(saving, {
    // f.stay keeps the in-flight save alive because `current` does not change.
    edit: f.stay(({ current }, { draft }: v.InferInput<typeof fields>) => ({
      current,
      queued: draft,
    })),
    save: f.task({
      input: "current",
      // On a `run: "observed"` actor, finish an in-flight write even if the last subscriber leaves.
      onUnsubscribe: "finish",
      done: [
        // Check `=== undefined` (not truthiness) so clearing the text to "" still saves.
        f.to("saving", ({ queued }) => (queued === undefined ? f.skip : { current: queued })),
        "idle",
      ],
      fail: f.to("failed", ({ current, queued }) => ({ draft: queued ?? current })),
    }),
  }),
  failed: f.on(draft, { edit: "editing", retry: save }),
})
```

```ts
// auto-save-http.ts
import type * as f from "@understudy-build/fsm"

import type { drafts } from "./auto-save.js"

export function draftWork(id: string): f.TasksOf<typeof drafts> {
  return {
    async save(draft, { signal }) {
      const response = await fetch(`/api/documents/${encodeURIComponent(id)}/draft`, {
        method: "PUT",
        body: draft,
        signal,
      })
      // fetch() resolves on 4xx/5xx, so throw to trigger the machine's `fail` route.
      if (!response.ok) throw new Error(`Save failed (HTTP ${response.status})`)
    },
  }
}
```

In this repository, `pnpm run demo` writes `artifacts/autosave.html`, an offline interactive demo for trying retries, delays, and cancellation.

## Absolute deadlines and debounce

XState only has relative `after` delays. `@understudy-build/fsm/activities` adds `deadline` (fixed timestamp) and `debounce` (resets on every accepted event while staying in the same state):

| Timer                | Fires                                     | Resets on `f.stay` when                                                                             |
| -------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `f.after(ms, next)`  | `ms` milliseconds after state entry       | Never, unless you pass `f.after(ms, { key, when, next })` and `key` or `when` changes               |
| `deadline(at, next)` | At the epoch timestamp `at(data)` returns | The returned timestamp changes                                                                      |
| `debounce(ms, next)` | After `ms` with no accepted user events   | Any accepted event arrives (even if data is unchanged). Internal task/timer replies do not reset it |

Here a quote expires at a fixed deadline (`400 ms`) even though typing keeps postponing the `300 ms` debounced submit:

```ts
import * as f from "@understudy-build/fsm"
import { deadline, debounce } from "@understudy-build/fsm/activities"
import * as check from "@understudy-build/fsm/verify"

const quote = f.machine("idle", {
  idle: { open: "editing" },
  editing: f.on(f.data<{ expires: number; text: string }>, {
    // f.stay resets `submit` (debounce) but leaves `expire` (deadline) untouched.
    edit: f.stay(({ expires }, { text }: { text: string }) => ({ expires, text })),
    expire: deadline(({ expires }) => expires, "closed"),
    submit: debounce(300, "sent"),
  }),
  closed: {},
  sent: {},
})

const page = check.simulate(quote) // starts virtual clock at 0 ms
page.send("open", { expires: 400, text: "A" })
page.advance(250)
page.send("edit", { text: "A" }) // postpones submit to 550 ms, but deadline stays at 400 ms
page.advance(150) // now at 400 ms -> deadline fires first
console.log(page.get().state) // closed
```

- Delays and timestamps must be finite, nonnegative milliseconds. Actors read `Date.now()` unless you pass a custom `clock`; `simulate` starts at `0`.
- An invalid deadline throws `RangeError` before the transition commits, leaving current timers untouched.
- An already-past deadline fires on the next clock turn (with `virtualClock`, call `advance(0)`).
- When a `run: "observed"` actor resumes after pausing, `after` and `debounce` restart with their full delay, while `deadline` keeps its absolute timestamp.
