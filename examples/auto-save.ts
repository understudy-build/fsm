import * as p from "../src/index.js"

const draft = p.state({ draft: "string" })
const writing = p.state({ current: "string", "queued?": "string" })
const save = draft.to("saving", ({ draft }) => ({ current: draft }))

export const drafts = p.machine("idle", {
  idle: { edit: "editing" },
  editing: draft({ edit: "editing", [p.after]: [1_500, save] }),
  saving: (on) =>
    on(writing, {
      edit: p.stay(({ current }, { draft }) => ({ current, queued: draft })),
      [p.task]: {
        onUnsubscribe: "finish",
        done: [
          p.to("saving", ({ queued }) => (queued === undefined ? p.skip : { current: queued })),
          "idle",
        ],
        fail: p.to("failed", ({ current, queued }) => ({ draft: queued ?? current })),
      },
    }),
  failed: draft({ edit: "editing", retry: save }),
})

type Save = (draft: string, signal: AbortSignal) => Promise<void>

export function autoSave(save: Save, options: { clock?: p.Clock; onStep?: () => void } = {}) {
  return p.actor(drafts, {
    ...options,
    work: { saving: ({ current }, { signal }) => save(current, signal) },
  })
}
