import * as f from "@understudy-build/fsm"
import * as v from "valibot"

const fields = v.object({ draft: v.string() })
const draft = f.schema(fields)
const saving = f.schema(v.object({ current: v.string(), queued: v.exactOptional(v.string()) }))
const save = f.to("saving", ({ draft }: v.InferOutput<typeof fields>) => ({ current: draft }))

export const drafts = f.machine("idle", {
  idle: { edit: "editing" },
  editing: f.on(draft, { edit: f.to("editing"), debounce: f.after(1_500, save) }),
  saving: f.on(saving, {
    edit: f.stay(({ current }, { draft }: v.InferInput<typeof fields>) => ({
      current,
      queued: draft,
    })),
    save: f.task({
      input: "current",
      onUnsubscribe: "finish",
      done: [
        f.to("saving", ({ queued }) => (queued === undefined ? f.skip : { current: queued })),
        f.to("saved", ({ current }) => ({ draft: current })),
      ],
      fail: f.to("failed", ({ current, queued }) => ({ draft: queued ?? current })),
    }),
  }),
  failed: f.on(draft, { edit: "editing", retry: save }),
  saved: f.on(draft, { edit: "editing" }),
})

type Save = (draft: string, signal: AbortSignal) => Promise<void>

export function autoSave(save: Save, options: { clock?: f.Clock; run?: "observed" } = {}) {
  return f.actor(drafts, {
    ...options,
    tasks: { save: (current, { signal }) => save(current, signal) },
  })
}
