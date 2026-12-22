import * as v from "valibot"
import * as f from "@local/fsm"

const fields = v.object({ draft: v.string() })
const draft = f.schema(fields)
const saving = f.schema(v.object({ current: v.string(), queued: v.exactOptional(v.string()) }))
const save = draft.to("saving", ({ draft }) => ({ current: draft }))

const finish = { until: ["idle", "failed"] } as const
const flush = f.request(save, finish)
export const drafts = f.machine("idle", {
  idle: { flush: f.request("idle", finish), edit: "editing" },
  editing: draft({ flush, edit: f.to("editing"), debounce: f.after(1_500, save) }),
  saving: saving({
    flush: f.request(
      f.stay(({ current, queued }: { current: string; queued?: string }) => ({
        current,
        ...(queued === undefined ? {} : { queued }),
      })),
      finish,
    ),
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
  failed: draft({ flush, edit: "editing", retry: save }),
})

type Save = (draft: string, signal: AbortSignal) => Promise<void>

export function autoSave(save: Save, options: { clock?: f.Clock } = {}) {
  return f.actor(drafts, {
    ...options,
    tasks: { save: (current, { signal }) => save(current, signal) },
  })
}
