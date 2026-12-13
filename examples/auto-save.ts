import * as f from "../src/index.js"

const draft = f.state({ draft: "string" })
const save = draft.to("saving", ({ draft }) => ({ current: draft }))

export const drafts = f.machine("idle", {
  idle: { edit: "editing" },
  editing: draft({ edit: "editing", [f.after]: [1_500, save] }),
  saving: (on) =>
    on(f.state({ current: "string", "queued?": "string" }), {
      edit: f.stay(({ current }, { draft }) => ({ current, queued: draft })),
      [f.task]: {
        onUnsubscribe: "finish",
        done: [
          f.to("saving", ({ queued }) => (queued === undefined ? f.skip : { current: queued })),
          "idle",
        ],
        fail: f.to("failed", ({ current, queued }) => ({ draft: queued ?? current })),
      },
    }),
  failed: draft({ edit: "editing", retry: save }),
})

type Save = (draft: string, signal: AbortSignal) => Promise<void>

export function autoSave(save: Save, options: { clock?: f.Clock; onStep?: () => void } = {}) {
  return f.actor(drafts, {
    ...options,
    work: { saving: ({ current }, { signal }) => save(current, signal) },
  })
}
